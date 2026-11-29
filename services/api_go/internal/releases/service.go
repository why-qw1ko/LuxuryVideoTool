package releases

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

const MaxAPKSize int64 = 256 << 20

var (
	ErrInvalidAPK = errors.New("invalid APK or package identity")
	ErrTooLarge   = errors.New("APK exceeds size limit")
	ErrInput      = errors.New("invalid release metadata")
	ErrConflict   = errors.New("release changed, reload before editing")
	ErrNotFound   = errors.New("release not found")
	ErrDowngrade  = errors.New("release version must increase")
	ErrBusy       = errors.New("another APK is uploading")
)

type Release struct {
	ID                 string `json:"id"`
	VersionCode        int    `json:"versionCode"`
	VersionName        string `json:"versionName"`
	Changelog          string `json:"changelog"`
	ForceUpdate        bool   `json:"forceUpdate"`
	BrowserDownload    bool   `json:"browserDownload"`
	BrowserDownloadURL string `json:"browserDownloadUrl"`
	InAppDownloadURL   string `json:"inAppDownloadUrl"`
	PushDisabled       bool   `json:"pushDisabled"`
	PackageName        string `json:"packageName"`
	Size               int64  `json:"size"`
	SHA256             string `json:"sha256"`
	DownloadURL        string `json:"downloadUrl"`
	PublishedAt        string `json:"publishedAt"`
}

type State struct {
	Draft   *Release `json:"draft"`
	Release *Release `json:"release"`
}

type DraftInput struct {
	DraftID     string `json:"draftId"`
	VersionCode int    `json:"versionCode"`
	VersionName string `json:"versionName"`
	Changelog   string `json:"changelog"`
	ForceUpdate bool   `json:"forceUpdate"`
}

type PolicyInput struct {
	ReleaseID          string  `json:"releaseId"`
	ForceUpdate        *bool   `json:"forceUpdate"`
	BrowserDownload    *bool   `json:"browserDownload"`
	BrowserDownloadURL *string `json:"browserDownloadUrl"`
	InAppDownloadURL   *string `json:"inAppDownloadUrl"`
	PushDisabled       *bool   `json:"pushDisabled"`
}

type Service struct {
	db        *sql.DB
	directory string
	uploading chan struct{}
}

func New(db *sql.DB, dataDir string) (*Service, error) {
	if db == nil || strings.TrimSpace(dataDir) == "" {
		return nil, errors.New("invalid Android release storage")
	}
	directory, err := filepath.Abs(filepath.Join(dataDir, "releases", "android"))
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(directory, 0o700); err != nil {
		return nil, fmt.Errorf("create APK directory: %w", err)
	}
	return &Service{db: db, directory: directory, uploading: make(chan struct{}, 1)}, nil
}

type stateReader interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

func readState(ctx context.Context, reader stateReader) (State, error) {
	var payload string
	if err := reader.QueryRowContext(ctx, "SELECT payload FROM android_release_state WHERE id=1").Scan(&payload); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return State{}, nil
		}
		return State{}, err
	}
	var state State
	if err := json.Unmarshal([]byte(payload), &state); err != nil {
		return State{}, err
	}
	return state, nil
}

func (s *Service) State(ctx context.Context) (State, error) {
	return readState(ctx, s.db)
}

func (s *Service) mutate(ctx context.Context, change func(*sql.Tx, *State) error) (State, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return State{}, err
	}
	defer tx.Rollback()
	state, err := readState(ctx, tx)
	if err != nil {
		return State{}, err
	}
	if err := change(tx, &state); err != nil {
		return State{}, err
	}
	payload, err := json.Marshal(state)
	if err != nil {
		return State{}, err
	}
	if _, err := tx.ExecContext(ctx, "INSERT INTO android_release_state(id,payload) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload", string(payload)); err != nil {
		return State{}, err
	}
	if err := tx.Commit(); err != nil {
		return State{}, err
	}
	return state, nil
}

func (s *Service) Upload(ctx context.Context, source io.Reader) (State, error) {
	select {
	case s.uploading <- struct{}{}:
		defer func() { <-s.uploading }()
	default:
		return State{}, ErrBusy
	}
	file, err := os.CreateTemp(s.directory, ".upload-*.part")
	if err != nil {
		return State{}, err
	}
	temporary := file.Name()
	defer func() { file.Close(); os.Remove(temporary) }()
	hash := sha256.New()
	size, err := io.Copy(io.MultiWriter(file, hash), io.LimitReader(contextReader{ctx, source}, MaxAPKSize+1))
	if size > MaxAPKSize {
		return State{}, ErrTooLarge
	}
	if err != nil {
		return State{}, err
	}
	if err := ctx.Err(); err != nil {
		return State{}, err
	}
	if err := file.Sync(); err != nil {
		return State{}, err
	}
	if err := file.Close(); err != nil {
		return State{}, err
	}
	identity, err := inspectAPK(temporary)
	if err != nil {
		return State{}, err
	}
	var random [16]byte
	if _, err := rand.Read(random[:]); err != nil {
		return State{}, err
	}
	id := hex.EncodeToString(random[:])
	release := Release{ID: id, VersionCode: identity.VersionCode, VersionName: identity.VersionName,
		PackageName: identity.PackageName, Size: size, SHA256: hex.EncodeToString(hash.Sum(nil)),
		DownloadURL: "/api/v1/app/android/releases/" + id + "/apk"}
	final := s.apkPath(id)
	if err := os.Rename(temporary, final); err != nil {
		return State{}, err
	}
	var obsolete string
	state, err := s.mutate(ctx, func(tx *sql.Tx, state *State) error {
		payload, err := json.Marshal(release)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "INSERT INTO android_release_apks(id,metadata) VALUES(?,?)", id, string(payload)); err != nil {
			return err
		}
		if state.Draft != nil {
			result, err := tx.ExecContext(ctx, "DELETE FROM android_release_apks WHERE id=? AND published_at IS NULL", state.Draft.ID)
			if err != nil {
				return err
			}
			if count, err := result.RowsAffected(); err != nil {
				return err
			} else if count == 1 {
				obsolete = state.Draft.ID
			}
		}
		state.Draft = &release
		return nil
	})
	if err != nil {
		os.Remove(final)
		return State{}, err
	}
	if obsolete != "" {
		if err := os.Remove(s.apkPath(obsolete)); err != nil && !errors.Is(err, os.ErrNotExist) {
			slog.Error("remove replaced APK draft", "release_id", obsolete)
		}
	}
	return state, nil
}

type contextReader struct {
	ctx    context.Context
	reader io.Reader
}

func (r contextReader) Read(data []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	return r.reader.Read(data)
}

func (s *Service) SaveDraft(ctx context.Context, input DraftInput) (State, error) {
	if input.DraftID == "" || utf8.RuneCountInString(input.Changelog) > 10000 || !utf8.ValidString(input.Changelog) {
		return State{}, ErrInput
	}
	return s.mutate(ctx, func(_ *sql.Tx, state *State) error {
		if state.Draft == nil || state.Draft.ID != input.DraftID {
			return ErrConflict
		}
		if input.VersionCode != state.Draft.VersionCode || input.VersionName != state.Draft.VersionName {
			return ErrInput
		}
		state.Draft.Changelog = strings.TrimSpace(input.Changelog)
		return nil
	})
}

func (s *Service) Publish(ctx context.Context, draftID string, expected ...State) (State, error) {
	if draftID == "" || len(expected) > 1 {
		return State{}, ErrInput
	}
	return s.mutate(ctx, func(tx *sql.Tx, state *State) error {
		if state.Draft == nil || state.Draft.ID != draftID {
			return ErrConflict
		}
		if len(expected) == 1 && (!sameReleaseSnapshot(state.Draft, expected[0].Draft) || !sameReleaseSnapshot(state.Release, expected[0].Release)) {
			return ErrConflict
		}
		draft := *state.Draft
		if state.Release != nil && (draft.VersionCode < state.Release.VersionCode || (draft.VersionCode == state.Release.VersionCode && draft.SHA256 != state.Release.SHA256)) {
			return ErrDowngrade
		}
		file, err := os.Open(s.apkPath(draft.ID))
		if err != nil {
			return ErrNotFound
		}
		defer file.Close()
		info, err := file.Stat()
		if err != nil || info.Size() != draft.Size {
			return ErrInvalidAPK
		}
		// Publication preserves the active policy, including when an old draft
		// contains a previously saved force-update flag.
		draft.ForceUpdate = false
		draft.BrowserDownload = false
		draft.BrowserDownloadURL = ""
		draft.InAppDownloadURL = ""
		draft.PushDisabled = false
		if current := state.Release; current != nil {
			draft.ForceUpdate = current.ForceUpdate
			draft.BrowserDownload = current.BrowserDownload
			draft.BrowserDownloadURL = current.BrowserDownloadURL
			draft.InAppDownloadURL = current.InAppDownloadURL
			draft.PushDisabled = current.PushDisabled
		}
		publishedAt := time.Now().UTC()
		draft.PublishedAt = publishedAt.Format(time.RFC3339Nano)
		result, err := tx.ExecContext(ctx, "UPDATE android_release_apks SET published_at=? WHERE id=?", publishedAt.UnixMilli(), draft.ID)
		if err != nil {
			return err
		}
		if count, err := result.RowsAffected(); err != nil || count != 1 {
			return ErrNotFound
		}
		if err := archivePublication(ctx, tx, draft, publishedAt.UnixMilli()); err != nil {
			return err
		}
		state.Release = &draft
		draftCopy := draft
		state.Draft = &draftCopy
		return nil
	})
}

func sameReleaseSnapshot(left, right *Release) bool {
	if left == nil || right == nil {
		return left == right
	}
	return *left == *right
}

func (s *Service) SetPolicy(ctx context.Context, input PolicyInput) (State, error) {
	if input.ReleaseID == "" || (input.ForceUpdate == nil && input.BrowserDownload == nil && input.BrowserDownloadURL == nil && input.InAppDownloadURL == nil && input.PushDisabled == nil) {
		return State{}, ErrInput
	}
	if input.BrowserDownloadURL != nil {
		value := strings.TrimSpace(*input.BrowserDownloadURL)
		if !validBrowserDownloadURL(value) {
			return State{}, ErrInput
		}
		input.BrowserDownloadURL = &value
	}
	if input.InAppDownloadURL != nil {
		value := strings.TrimSpace(*input.InAppDownloadURL)
		if !validBrowserDownloadURL(value) {
			return State{}, ErrInput
		}
		input.InAppDownloadURL = &value
	}
	return s.mutate(ctx, func(_ *sql.Tx, state *State) error {
		if state.Release == nil || state.Release.ID != input.ReleaseID {
			return ErrConflict
		}
		if input.ForceUpdate != nil {
			state.Release.ForceUpdate = *input.ForceUpdate
		}
		if input.BrowserDownload != nil {
			state.Release.BrowserDownload = *input.BrowserDownload
		}
		if input.BrowserDownloadURL != nil {
			state.Release.BrowserDownloadURL = *input.BrowserDownloadURL
		}
		if input.InAppDownloadURL != nil {
			state.Release.InAppDownloadURL = *input.InAppDownloadURL
		}
		if input.PushDisabled != nil {
			state.Release.PushDisabled = *input.PushDisabled
		}
		return nil
	})
}

func validBrowserDownloadURL(value string) bool {
	if value == "" {
		return true
	}
	if len(value) > 2048 || !utf8.ValidString(value) || strings.IndexFunc(value, func(r rune) bool { return unicode.IsControl(r) || unicode.IsSpace(r) }) >= 0 {
		return false
	}
	if strings.ContainsAny(value, "\\<>\"{}|^`") {
		return false
	}
	parsed, err := url.Parse(value)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" || parsed.User != nil || parsed.Opaque != "" {
		return false
	}
	// Java URI permits square brackets in the authority/query/fragment, but
	// requires them to be percent-encoded in the path. Inspect the raw input
	// so an encoded %5B/%5D remains valid.
	rawPath := value[strings.Index(value, "://")+3+len(parsed.Host):]
	if end := strings.IndexAny(rawPath, "?#"); end >= 0 {
		rawPath = rawPath[:end]
	}
	if strings.ContainsAny(rawPath, "[]") {
		return false
	}
	if _, err := url.QueryUnescape(parsed.RawQuery); err != nil {
		return false
	}
	if port := parsed.Port(); port != "" {
		value, err := strconv.Atoi(port)
		if err != nil || value < 0 || value > 65535 {
			return false
		}
	} else if strings.HasSuffix(parsed.Host, ":") {
		return false
	}
	host := parsed.Hostname()
	if host == "" {
		return false
	}
	if net.ParseIP(host) != nil {
		return true
	}
	// Keep browser links compatible with Android's URI host parsing. Domain
	// names may use their ASCII (punycode) representation without DNS lookups.
	if len(host) > 253 {
		return false
	}
	for _, label := range strings.Split(strings.TrimSuffix(host, "."), ".") {
		if len(label) == 0 || len(label) > 63 || label[0] == '-' || label[len(label)-1] == '-' {
			return false
		}
		for _, character := range label {
			if !(character >= 'a' && character <= 'z' || character >= 'A' && character <= 'Z' || character >= '0' && character <= '9' || character == '-') {
				return false
			}
		}
	}
	return true
}

func (s *Service) apkPath(id string) string {
	return filepath.Join(s.directory, id+".apk")
}

func (s *Service) OpenPublished(ctx context.Context, id string) (*os.File, Release, error) {
	if len(id) != 32 {
		return nil, Release{}, ErrNotFound
	}
	if _, err := hex.DecodeString(id); err != nil {
		return nil, Release{}, ErrNotFound
	}
	var payload string
	if err := s.db.QueryRowContext(ctx, "SELECT metadata FROM android_release_apks WHERE id=? AND published_at IS NOT NULL", id).Scan(&payload); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, Release{}, ErrNotFound
		}
		return nil, Release{}, err
	}
	var release Release
	if err := json.Unmarshal([]byte(payload), &release); err != nil {
		return nil, Release{}, err
	}
	file, err := os.Open(s.apkPath(id))
	if errors.Is(err, os.ErrNotExist) {
		return nil, Release{}, ErrNotFound
	}
	return file, release, err
}
