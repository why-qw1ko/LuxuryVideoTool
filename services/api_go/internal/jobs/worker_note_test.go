package jobs

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/why-qw1ko/LuxuryVideoTool/services/api_go/internal/asr"
	"github.com/why-qw1ko/LuxuryVideoTool/services/api_go/internal/auth"
	"github.com/why-qw1ko/LuxuryVideoTool/services/api_go/internal/database"
	ownedfiles "github.com/why-qw1ko/LuxuryVideoTool/services/api_go/internal/files"
	"github.com/why-qw1ko/LuxuryVideoTool/services/api_go/internal/media"
	"github.com/why-qw1ko/LuxuryVideoTool/services/api_go/internal/resolver"
)

// blockingDownloader 阻塞直到上下文取消，模拟外部 CDN 卡死。
type blockingDownloader struct{}

func (b *blockingDownloader) Download(ctx context.Context, _, _, _ string, _ int64) (media.DownloadResult, error) {
	<-ctx.Done()
	return media.DownloadResult{}, ctx.Err()
}

// full 必须识别实际背景音，并保留配图、音乐和原发布文案。
func TestWorkerNoteFullDownloadsImagesAndTranscribesMusic(t *testing.T) {
	ctx := context.Background()
	fixturePath, ffmpeg, ffprobe := noteAudioFixture(t)
	db, err := database.Open(ctx, filepath.Join(t.TempDir(), "jobs.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	now := time.Now().UTC()
	users := auth.NewSQLiteRepository(db)
	if err := users.CreateUser(ctx, auth.User{ID: "user-1", UsernameNormalized: "user", DisplayName: "User", PasswordHash: "hash", Role: auth.RoleUser, IsActive: true, CreatedAt: now, UpdatedAt: now}); err != nil {
		t.Fatal(err)
	}

	repo := NewSQLiteRepository(db)
	job := Job{ID: "job-note", UserID: "user-1", InputText: "https://www.douyin.com/note/111", InputURL: "https://www.douyin.com/note/111", Action: "full", Status: "queued", IdempotencyKey: "key", MaxAttempts: 3, CreatedAt: now, UpdatedAt: now}
	if err := repo.CreateQueued(ctx, job); err != nil {
		t.Fatal(err)
	}
	claimed, err := repo.ClaimNext(ctx, "worker", now, time.Minute)
	if err != nil {
		t.Fatal(err)
	}

	noteWork := resolver.Work{
		ID: "work-note", DouyinWorkID: "111", Type: "note",
		CanonicalURL: "https://www.douyin.com/note/111", Title: "图文标题", Description: "图文配文内容",
		AuthorName: "作者",
		Images: []resolver.Image{
			{URL: "https://p1.douyinpic.com/static.jpg", Width: 100, Height: 100, AnimatedURL: "https://v1.douyinvod.com/animated.mp4"},
			{URL: "https://p2.douyinpic.com/static2.jpg", Width: 200, Height: 200},
		},
		MusicURL:     "https://sf3-cdn-tos.douyinstatic.com/music.mp3",
		ResolverName: "fake", ResolverVersion: resolver.DouyinResolverVersion, ResolvedAt: now,
	}
	resolverService := resolver.NewService(&resolver.Fake{Work: noteWork}, resolver.NewSQLiteCache(db), 6*time.Hour, resolver.DouyinResolverVersion)

	fileRepo := ownedfiles.NewRepository(db)
	storage, err := ownedfiles.NewStorage(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	provider := &asr.Fake{Result: asr.TranscribeResult{RawText: "实际背景音识别内容"}}
	transcriber := &Transcriber{ASR: asr.NewService(provider, nil, asr.NewRepository(db), asr.Budget{}), FFmpeg: media.FFmpeg{Path: ffmpeg}, Probe: media.Probe{Path: ffprobe}, FileRepo: fileRepo, Storage: storage}
	worker := NewWorker(repo, resolverService, &noteFixtureDownloader{audioPath: fixturePath}, fileRepo, storage, transcriber, WorkerConfig{Concurrency: 1, Lease: time.Minute, Heartbeat: time.Minute, Poll: time.Second, MaxVideoBytes: 1 << 30, VideoRetention: time.Hour})

	if err := worker.process(ctx, "worker", claimed); err != nil {
		t.Fatalf("process note job: %v", err)
	}

	finished, err := repo.FindByID(ctx, "user-1", "job-note")
	if err != nil {
		t.Fatal(err)
	}
	if finished.Status != "completed" {
		t.Fatalf("status = %q, want completed", finished.Status)
	}
	files, err := repo.FindFiles(ctx, "user-1", "job-note")
	if err != nil {
		t.Fatal(err)
	}
	var resultTextCount, mediaCount, musicCount, mediaExpired int
	for _, f := range files {
		switch f.Kind {
		case "image", "animated":
			mediaCount++
			if f.ExpiresAt == nil {
				t.Fatalf("media file %s (%s) missing ExpiresAt", f.Name, f.Kind)
			}
			mediaExpired++
		case "music":
			musicCount++
			if f.ExpiresAt == nil {
				t.Fatalf("music file %s missing ExpiresAt", f.Name)
			}
		case "result_text":
			resultTextCount++
		}
	}
	if mediaCount != 2 || mediaExpired != 2 {
		t.Fatalf("media files=%d (with expiry=%d), want 2 each; files=%#v", mediaCount, mediaExpired, files)
	}
	if musicCount != 1 {
		t.Fatalf("music=%d, want 1; files=%#v", musicCount, files)
	}
	if resultTextCount != 1 {
		t.Fatalf("result_text=%d, want 1; files=%#v", resultTextCount, files)
	}
	result, ok := finished.Result.(map[string]any)
	if !ok {
		t.Fatalf("result not a map: %#v", finished.Result)
	}
	if got := result["normalizedText"]; got != "实际背景音识别内容" || provider.Calls != 1 || result["asrProvider"] != "fake" {
		t.Fatalf("normalizedText=%v provider=%v calls=%d; want actual transcription", got, result["asrProvider"], provider.Calls)
	}
	if finished.Work == nil || finished.Work.Description != "图文配文内容" || result["mediaDownload"] == nil {
		t.Fatalf("lost caption or media statistics: work=%+v result=%v", finished.Work, result)
	}
}

// 图文/动图统一行为：download 动作同样下载配图并生成配文结果。
func TestWorkerNoteDownloadProducesMediaAndCaption(t *testing.T) {
	ctx := context.Background()
	db, err := database.Open(ctx, filepath.Join(t.TempDir(), "jobs.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	now := time.Now().UTC()
	users := auth.NewSQLiteRepository(db)
	if err := users.CreateUser(ctx, auth.User{ID: "user-1", UsernameNormalized: "user", DisplayName: "User", PasswordHash: "hash", Role: auth.RoleUser, IsActive: true, CreatedAt: now, UpdatedAt: now}); err != nil {
		t.Fatal(err)
	}
	repo := NewSQLiteRepository(db)
	job := Job{ID: "job-dl", UserID: "user-1", InputText: "https://www.douyin.com/note/222", InputURL: "https://www.douyin.com/note/222", Action: "download", Status: "queued", IdempotencyKey: "key", MaxAttempts: 3, CreatedAt: now, UpdatedAt: now}
	if err := repo.CreateQueued(ctx, job); err != nil {
		t.Fatal(err)
	}
	claimed, err := repo.ClaimNext(ctx, "worker", now, time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	noteWork := resolver.Work{
		ID: "work-dl", DouyinWorkID: "222", Type: "note", CanonicalURL: "https://www.douyin.com/note/222",
		Title: "图文", Description: "配文", AuthorName: "作者",
		Images:       []resolver.Image{{URL: "https://p1.douyinpic.com/a.jpg"}},
		ResolverName: "fake", ResolverVersion: resolver.DouyinResolverVersion, ResolvedAt: now,
	}
	resolverService := resolver.NewService(&resolver.Fake{Work: noteWork}, resolver.NewSQLiteCache(db), 6*time.Hour, resolver.DouyinResolverVersion)
	fileRepo := ownedfiles.NewRepository(db)
	storage, _ := ownedfiles.NewStorage(t.TempDir())
	worker := NewWorker(repo, resolverService, &media.FakeDownloader{Result: media.DownloadResult{MIMEType: "image/jpeg", SizeBytes: 10, SHA256: "aa"}}, fileRepo, storage, &Transcriber{FileRepo: fileRepo, Storage: storage}, WorkerConfig{Concurrency: 1, Lease: time.Minute, Heartbeat: time.Minute, Poll: time.Second, MaxVideoBytes: 1 << 30, VideoRetention: time.Hour})

	if err := worker.process(ctx, "worker", claimed); err != nil {
		t.Fatalf("process note download: %v", err)
	}
	finished, err := repo.FindByID(ctx, "user-1", "job-dl")
	if err != nil {
		t.Fatal(err)
	}
	if finished.Status != "completed" {
		t.Fatalf("status = %q, want completed", finished.Status)
	}
	files, _ := repo.FindFiles(ctx, "user-1", "job-dl")
	var imageCount, resultTextCount int
	for _, f := range files {
		switch f.Kind {
		case "image", "animated":
			imageCount++
		case "result_text":
			resultTextCount++
		}
	}
	if imageCount != 1 || resultTextCount != 1 {
		t.Fatalf("image=%d result_text=%d, want 1 each; files=%#v", imageCount, resultTextCount, files)
	}
	result, ok := finished.Result.(map[string]any)
	if !ok {
		t.Fatalf("result not a map: %#v", finished.Result)
	}
	if result["normalizedText"] != "配文" {
		t.Fatalf("normalizedText = %v, want 配文", result["normalizedText"])
	}
}

// 下载阶段取消：processNote 应返回 context.Canceled 并将任务标记为 cancelled（而非 failed 或一直挂着）。
func TestWorkerNoteCancelDuringDownload(t *testing.T) {
	ctx := context.Background()
	db, err := database.Open(ctx, filepath.Join(t.TempDir(), "jobs.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	now := time.Now().UTC()
	users := auth.NewSQLiteRepository(db)
	if err := users.CreateUser(ctx, auth.User{ID: "user-1", UsernameNormalized: "user", DisplayName: "User", PasswordHash: "hash", Role: auth.RoleUser, IsActive: true, CreatedAt: now, UpdatedAt: now}); err != nil {
		t.Fatal(err)
	}
	repo := NewSQLiteRepository(db)
	job := Job{ID: "job-cancel", UserID: "user-1", InputText: "https://www.douyin.com/note/333", InputURL: "https://www.douyin.com/note/333", Action: "download", Status: "queued", IdempotencyKey: "k", MaxAttempts: 3, CreatedAt: now, UpdatedAt: now}
	if err := repo.CreateQueued(ctx, job); err != nil {
		t.Fatal(err)
	}
	claimed, err := repo.ClaimNext(ctx, "worker", now, time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	noteWork := resolver.Work{
		ID: "work-c", DouyinWorkID: "333", Type: "note", CanonicalURL: "https://www.douyin.com/note/333",
		Title: "图文", Description: "配文", AuthorName: "作者",
		Images:       []resolver.Image{{URL: "https://p1.douyinpic.com/a.jpg", AnimatedURL: "https://v1.douyinvod.com/a.mp4"}},
		ResolverName: "fake", ResolverVersion: resolver.DouyinResolverVersion, ResolvedAt: now,
	}
	resolverService := resolver.NewService(&resolver.Fake{Work: noteWork}, resolver.NewSQLiteCache(db), 6*time.Hour, resolver.DouyinResolverVersion)
	fileRepo := ownedfiles.NewRepository(db)
	storage, _ := ownedfiles.NewStorage(t.TempDir())
	worker := NewWorker(repo, resolverService, &blockingDownloader{}, fileRepo, storage, &Transcriber{FileRepo: fileRepo, Storage: storage}, WorkerConfig{Concurrency: 1, Lease: time.Minute, Heartbeat: time.Minute, Poll: time.Second, MaxVideoBytes: 1 << 30, VideoRetention: time.Hour})

	done := make(chan error, 1)
	go func() { done <- worker.process(ctx, "worker", claimed) }()
	time.Sleep(150 * time.Millisecond) // 等待进入下载阶段
	worker.Cancel("job-cancel")
	err = <-done
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("process err = %v, want context.Canceled", err)
	}
	finished, err := repo.FindByID(ctx, "user-1", "job-cancel")
	if err != nil {
		t.Fatal(err)
	}
	if finished.Status != "cancelled" {
		t.Fatalf("status = %q, want cancelled (not failed/stuck)", finished.Status)
	}
}

// 只使用本地合成音频和假识别供应商，验证 ASR 调用链而不访问外部服务。
func noteAudioFixture(t *testing.T) (string, string, string) {
	t.Helper()
	ffmpeg, err := exec.LookPath("ffmpeg")
	if err != nil {
		t.Skip("ffmpeg is not installed")
	}
	ffprobe, err := exec.LookPath("ffprobe")
	if err != nil {
		t.Skip("ffprobe is not installed")
	}
	path := filepath.Join(t.TempDir(), "background.mp3")
	cmd := exec.CommandContext(t.Context(), ffmpeg, "-nostdin", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-c:a", "libmp3lame", path)
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("create local music fixture: %v: %s", err, output)
	}
	return path, ffmpeg, ffprobe
}

type noteFixtureDownloader struct {
	audioPath string
	musicErr  error
}

func (d *noteFixtureDownloader) Download(_ context.Context, source, temporary, final string, _ int64) (media.DownloadResult, error) {
	body, mime := []byte("test image"), "image/jpeg"
	if strings.HasSuffix(source, ".mp3") {
		if d.musicErr != nil {
			return media.DownloadResult{}, d.musicErr
		}
		var err error
		body, err = os.ReadFile(d.audioPath)
		if err != nil {
			return media.DownloadResult{}, err
		}
		mime = "audio/mpeg"
	}
	if err := os.WriteFile(temporary, body, 0o600); err != nil {
		return media.DownloadResult{}, err
	}
	if err := os.Rename(temporary, final); err != nil {
		return media.DownloadResult{}, err
	}
	return media.DownloadResult{MIMEType: mime, SizeBytes: int64(len(body)), SHA256: "test"}, nil
}

func TestWorkerNoteTranscriptionDoesNotSubstituteCaption(t *testing.T) {
	fixturePath, ffmpeg, ffprobe := noteAudioFixture(t)
	for _, test := range []struct {
		name, action, musicURL, recognized, wantStatus, wantError string
		musicErr                                                  error
		asrMissing                                                bool
		cancelExtract, cancelASR                                  bool
	}{
		{name: "transcribe", action: "transcribe", musicURL: "https://media.example/background.mp3", recognized: "背景音里的真实语音", wantStatus: "completed"},
		{name: "same text still uses ASR", action: "full", musicURL: "https://media.example/background.mp3", recognized: "发布配文", wantStatus: "completed"},
		{name: "no background audio", action: "full", wantStatus: "failed", wantError: "BACKGROUND_AUDIO_UNAVAILABLE"},
		{name: "download failure", action: "full", musicURL: "https://media.example/background.mp3", musicErr: media.ErrDownload, wantStatus: "retry_wait", wantError: "MEDIA_DOWNLOAD_FAILED"},
		{name: "no speech", action: "full", musicURL: "https://media.example/background.mp3", wantStatus: "failed", wantError: "ASR_NO_SPEECH"},
		{name: "ASR unavailable", action: "full", musicURL: "https://media.example/background.mp3", asrMissing: true, wantStatus: "failed", wantError: "ASR_AUTH_FAILED"},
		{name: "cancel during audio extraction", action: "full", musicURL: "https://media.example/background.mp3", cancelExtract: true, wantStatus: "cancelled"},
		{name: "cancel during speech recognition", action: "transcribe", musicURL: "https://media.example/background.mp3", cancelASR: true, wantStatus: "cancelled"},
	} {
		t.Run(test.name, func(t *testing.T) {
			ctx := t.Context()
			db, err := database.Open(ctx, filepath.Join(t.TempDir(), "note.db"))
			if err != nil {
				t.Fatal(err)
			}
			defer db.Close()
			now := time.Now().UTC()
			if err := auth.NewSQLiteRepository(db).CreateUser(ctx, auth.User{ID: "owner", UsernameNormalized: "owner", DisplayName: "Owner", PasswordHash: "hash", Role: auth.RoleUser, IsActive: true, CreatedAt: now, UpdatedAt: now}); err != nil {
				t.Fatal(err)
			}
			repo := NewSQLiteRepository(db)
			job := Job{ID: "note-job", UserID: "owner", InputText: "https://www.douyin.com/note/111", InputURL: "https://www.douyin.com/note/111", Action: test.action, Status: "queued", IdempotencyKey: "key", MaxAttempts: 3, CreatedAt: now, UpdatedAt: now}
			if err := repo.CreateQueued(ctx, job); err != nil {
				t.Fatal(err)
			}
			claimed, err := repo.ClaimNext(ctx, "worker", now, time.Minute)
			if err != nil {
				t.Fatal(err)
			}
			work := resolver.Work{DouyinWorkID: "111", Type: "note", CanonicalURL: job.InputURL, Title: "图文", Description: "发布配文", Images: []resolver.Image{{URL: "https://media.example/image.jpg"}}, MusicURL: test.musicURL, ResolverVersion: resolver.DouyinResolverVersion, ResolvedAt: now}
			service := resolver.NewService(&resolver.Fake{Work: work}, resolver.NewSQLiteCache(db), time.Hour, resolver.DouyinResolverVersion)
			fileRepo := ownedfiles.NewRepository(db)
			storage, err := ownedfiles.NewStorage(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			provider := &asr.Fake{Result: asr.TranscribeResult{RawText: test.recognized}}
			var worker *Worker
			var selected asr.Provider = provider
			if test.cancelASR {
				selected = &cancelSpeechProvider{Fake: provider, cancel: func() { worker.Cancel(job.ID) }}
			}
			transcriber := &Transcriber{ASR: asr.NewService(selected, nil, asr.NewRepository(db), asr.Budget{}), FFmpeg: media.FFmpeg{Path: ffmpeg}, Probe: media.Probe{Path: ffprobe}, FileRepo: fileRepo, Storage: storage}
			if test.asrMissing {
				transcriber.ASR = nil
			}
			var workerRepo Repository = repo
			if test.cancelExtract {
				workerRepo = &cancelExtractRepository{Repository: repo, cancel: func() { worker.Cancel(job.ID) }}
			}
			worker = NewWorker(workerRepo, service, &noteFixtureDownloader{audioPath: fixturePath, musicErr: test.musicErr}, fileRepo, storage, transcriber, WorkerConfig{Concurrency: 1, Lease: time.Minute, Heartbeat: time.Minute, Poll: time.Second, MaxVideoBytes: 1 << 20, VideoRetention: time.Hour})
			processErr := worker.process(ctx, "worker", claimed)
			finished, err := repo.FindByID(ctx, job.UserID, job.ID)
			if err != nil {
				t.Fatal(err)
			}
			if finished.Status != test.wantStatus || (test.wantStatus == "completed" && processErr != nil) || finished.ErrorCode != test.wantError {
				t.Fatalf("status=%s code=%s process=%v; want %s/%s", finished.Status, finished.ErrorCode, processErr, test.wantStatus, test.wantError)
			}
			if test.wantStatus == "cancelled" && !errors.Is(processErr, context.Canceled) {
				t.Fatalf("cancellation was wrapped as another failure: %v", processErr)
			}
			if test.wantStatus == "completed" {
				result := finished.Result.(map[string]any)
				if result["normalizedText"] != test.recognized || result["asrProvider"] != "fake" || provider.Calls != 1 {
					t.Fatalf("did not use actual ASR: result=%v calls=%d", result, provider.Calls)
				}
			} else {
				files, err := repo.FindFiles(ctx, job.UserID, job.ID)
				if err != nil {
					t.Fatal(err)
				}
				for _, file := range files {
					if file.Kind == "result_text" {
						t.Fatalf("failure generated caption as transcript: %+v", file)
					}
				}
			}
		})
	}
}

type cancelExtractRepository struct {
	Repository
	cancel func()
}

func (r *cancelExtractRepository) SetStage(ctx context.Context, jobID, owner, status string, progress int, message string, at time.Time) error {
	if err := r.Repository.SetStage(ctx, jobID, owner, status, progress, message, at); err != nil {
		return err
	}
	if status == "extracting" {
		r.cancel()
	}
	return nil
}

type cancelSpeechProvider struct {
	*asr.Fake
	cancel func()
}

func (p *cancelSpeechProvider) Transcribe(context.Context, asr.TranscribeRequest) (asr.TranscribeResult, error) {
	p.cancel()
	return asr.TranscribeResult{}, asr.ErrFailed
}
