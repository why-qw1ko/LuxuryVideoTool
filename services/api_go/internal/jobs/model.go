package jobs

import (
	"context"
	"errors"
	"time"

	ownedfiles "github.com/why-qw1ko/LuxuryVideoTool/services/api_go/internal/files"
	"github.com/why-qw1ko/LuxuryVideoTool/services/api_go/internal/resolver"
)

var (
	ErrNotFound = errors.New("job not found")
	ErrIdempotencyConflict = errors.New("idempotency key reused with different request")
	ErrDailyTaskLimit = errors.New("daily task limit reached")
	ErrTaskActionDisabled = errors.New("task action disabled")
	ErrASRProviderUnavailable = errors.New("ASR provider unavailable")
	ErrBackgroundAudioUnavailable = errors.New("background audio unavailable")
	ErrNotCancellable = errors.New("job not cancellable")
	ErrNotRetryable = errors.New("job not retryable")
	ErrNotDeletable = errors.New("job not deletable")
	ErrFileDeleteFailed = errors.New("job file deletion failed")
	ErrInvalidOptions = errors.New("invalid job options")
	ErrLeaseLost = errors.New("job lease lost")
)

type Job struct {
	ID             string         `json:"id"`
	UserID         string         `json:"-"`
	OwnerUsername  string         `json:"ownerUsername,omitempty"`
	OwnerDisplayName string       `json:"ownerDisplayName,omitempty"`
	Work           *resolver.Work `json:"work,omitempty"`
	InputText      string         `json:"-"`
	InputURL       string         `json:"inputUrl,omitempty"`
	Action         string         `json:"action"`
	ASRProvider    string         `json:"asrProvider,omitempty"`
	Status         string         `json:"status"`
	Progress       int            `json:"progress"`
	StatusMessage  string         `json:"statusMessage"`
	IdempotencyKey string         `json:"-"`
	ForceRefresh   bool           `json:"-"`
	ErrorCode      string         `json:"-"`
	ErrorMessage   string         `json:"-"`
	Result         any            `json:"result"`
	MediaExpiresAt *time.Time     `json:"mediaExpiresAt,omitempty"`
	Music          *JobMusic      `json:"music,omitempty"`
	Error          *JobError      `json:"error"`
	CreatedAt      time.Time      `json:"createdAt"`
	UpdatedAt      time.Time      `json:"updatedAt"`
	CompletedAt    *time.Time     `json:"completedAt,omitempty"`
	AttemptCount   int            `json:"attemptCount"`
	MaxAttempts    int            `json:"maxAttempts"`
	LeaseOwner     string         `json:"-"`
	KeepVideo      bool           `json:"-"`
	LanguageHints  []string       `json:"-"`
	Hotwords       []string       `json:"-"`
}

type JobMusic struct {
	Source      string     `json:"source"`
	URL         string     `json:"url,omitempty"`
	FallbackURL string     `json:"fallbackUrl,omitempty"`
	FileID      string     `json:"fileId,omitempty"`
	ExpiresAt   *time.Time `json:"expiresAt,omitempty"`
	Title       string     `json:"title,omitempty"`
	Artist      string     `json:"artist,omitempty"`
}

type JobError struct {
	Code string `json:"code"`
	Message string `json:"message"`
}

type CreateInput struct {
	UserID, ShareText, IdempotencyKey string
	Action string
	DailyTaskLimit int
	ActionDisabled bool
	ASRProvider string
	ASRProviderUnavailable bool
	Force bool
	KeepVideo bool
	LanguageHints []string
	Hotwords []string
}

type ListInput struct {
	UserID string
	Query string
	Status string
	Action string
	Limit int
	Offset int
}

type JobPage struct {
	Items []Job `json:"items"`
	Total int `json:"total"`
	Limit int `json:"limit"`
	Offset int `json:"offset"`
}

type DeletedJobOwner struct {
	ID          string `json:"id"`
	Username    string `json:"username"`
	DisplayName string `json:"displayName"`
}

type JobSummary struct {
	ID               string       `json:"id"`
	Action           string       `json:"action"`
	Status           string       `json:"status"`
	Progress         int          `json:"progress"`
	CreatedAt        time.Time    `json:"createdAt"`
	UpdatedAt        time.Time    `json:"updatedAt"`
	Work             *WorkSummary `json:"work,omitempty"`
	MediaExpiresAt   *time.Time   `json:"mediaExpiresAt,omitempty"`
	OwnerUsername    string       `json:"ownerUsername,omitempty"`
	OwnerDisplayName string       `json:"ownerDisplayName,omitempty"`
}

type WorkSummary struct {
	Type            string     `json:"type"`
	Title           string     `json:"title"`
	AuthorName      string     `json:"authorName,omitempty"`
	DurationMS      int64      `json:"durationMs,omitempty"`
	Hashtags        []string   `json:"hashtags,omitempty"`
	CoverURL        string     `json:"coverUrl,omitempty"`
	CoverPreviewURL string     `json:"coverPreviewUrl,omitempty"`
	CoverFileID     string     `json:"-"`
	CoverExpiresAt  *time.Time `json:"-"`
}

type JobSummaryPage struct {
	Items  []JobSummary
	Total  int
	Limit  int
	Offset int
}

type DayCount struct {
	Day string `json:"day"`
	Count int `json:"count"`
}

type Stats struct {
	Total int `json:"totalJobs"`
	Today int `json:"todayJobs"`
	ByStatus map[string]int `json:"byStatus"`
	ByDay []DayCount `json:"byDay"`
}

type Step struct {
	ID string
	JobID string
	Name string
	Attempt int
	Status string
	StartedAt time.Time
	CompletedAt *time.Time
	Details map[string]any
	ErrorCode string
	ErrorMessage string
}

type Repository interface {
	FindByIdempotencyKey(ctx context.Context, userID, key string) (Job, error)
	CreateJob(ctx context.Context, job Job, dailyTaskLimit int) error
	DailyTaskUsage(ctx context.Context, userID, day string) (int, error)
	CompleteInfo(ctx context.Context, jobID, owner string, work resolver.Work, at time.Time) error
	Fail(ctx context.Context, jobID, owner, code, message string, at time.Time) error
	FindByID(ctx context.Context, userID, jobID string) (Job, error)
	FindAnyByID(ctx context.Context, jobID string) (Job, error)
	List(ctx context.Context, input ListInput) (JobPage, error)
	ListAll(ctx context.Context, input ListInput) (JobPage, error)
	ListDeletedJobOwners(ctx context.Context) ([]DeletedJobOwner, error)
	ListSummaries(ctx context.Context, input ListInput, withOwner bool) (JobSummaryPage, error)
	Stats(ctx context.Context, now time.Time) (Stats, error)
	Delete(ctx context.Context, userID, jobID string) error
	DeleteWithFiles(ctx context.Context, userID, jobID string, removeFile func(ownedfiles.File) error) error
	ClaimNext(ctx context.Context, owner string, now time.Time, lease time.Duration) (Job, error)
	Heartbeat(ctx context.Context, jobID, owner string, now time.Time, lease time.Duration) error
	SetResolved(ctx context.Context, jobID, owner string, work resolver.Work, at time.Time) error
	RequeueInterruptedResolve(ctx context.Context, jobID, owner string, at time.Time) error
	SetStage(ctx context.Context, jobID, owner, status string, progress int, message string, at time.Time) error
	CompleteDownload(ctx context.Context, jobID, owner string, fileID string, at time.Time) error
	RetryLater(ctx context.Context, jobID, owner, code, message string, retryAt, at time.Time) error
	CancelOwned(ctx context.Context, jobID, owner, message string, at time.Time) error
	Cancel(ctx context.Context, userID, jobID string, at time.Time) (bool, error)
	Retry(ctx context.Context, userID, jobID string, at time.Time) error
	Recover(ctx context.Context, now time.Time) (int64, error)
	BeginStep(ctx context.Context, step Step) error
	FinishStep(ctx context.Context, stepID, status, code, message string, details map[string]any, at time.Time) error
	FindFiles(ctx context.Context, userID, jobID string) ([]JobFile, error)
	DeleteFileRecord(ctx context.Context, fileID string) error
	DeleteFilesByJob(ctx context.Context, userID, jobID string) error
	FailExhaustedQueued(ctx context.Context, at time.Time) (int64, error)
	CompleteTranscription(ctx context.Context, jobID, owner string, result map[string]any, message string, at time.Time) error
	DeleteFilesByKind(ctx context.Context, jobID, kind string) error
}

type JobFile struct {
	ID           string     `json:"id"`
	Kind         string     `json:"kind"`
	Name         string     `json:"name"`
	MIMEType     string     `json:"mimeType"`
	SizeBytes    int64      `json:"sizeBytes"`
	ExpiresAt    *time.Time `json:"expiresAt,omitempty"`
	PreviewURL   string     `json:"previewUrl,omitempty"`
	ThumbnailURL string     `json:"thumbnailUrl,omitempty"`
}
