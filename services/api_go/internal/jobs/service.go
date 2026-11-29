package jobs

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/why-qw1ko/LuxuryVideoTool/services/api_go/internal/auth"
	ownedfiles "github.com/why-qw1ko/LuxuryVideoTool/services/api_go/internal/files"
	"github.com/why-qw1ko/LuxuryVideoTool/services/api_go/internal/resolver"
)

type Service struct {
	repo Repository
	resolver *resolver.Service
	now func() time.Time
	forceCancel func(string) bool
	musicRefresh musicRefreshState
}

func NewService(repo Repository, resolverService *resolver.Service) *Service { return &Service{repo: repo, resolver: resolverService, now: time.Now} }
func (s *Service) SetForceCancel(cancel func(string) bool) { s.forceCancel = cancel }

func (s *Service) CreateInfo(ctx context.Context, input CreateInput) (Job, bool, error) {
	input.Action = "info"
	if existing, err := s.findIdempotentJob(ctx, input); !errors.Is(err, ErrNotFound) {
		return existing, err == nil, err
	}
	if input.ActionDisabled {
		return Job{}, false, ErrTaskActionDisabled
	}
	parsed, err := resolver.ExtractInput(input.ShareText)
	if err != nil { return Job{}, false, err }
	now := s.now().UTC()
	id, err := auth.NewID(now)
	if err != nil { return Job{}, false, err }
	job := Job{ID: id, UserID: input.UserID, InputText: input.ShareText, InputURL: parsed.URL.String(), Action: "info", Status: "resolving", Progress: 10, StatusMessage: "正在读取作品信息", IdempotencyKey: input.IdempotencyKey, ForceRefresh: input.Force, CreatedAt: now, UpdatedAt: now}
	if existing, reused, err := s.createJob(ctx, input, job); err != nil || reused {
		return existing, reused, err
	}
	work, _, err := s.resolver.Resolve(ctx, input.ShareText, input.Force)
	if err != nil {
		code, message, _ := resolverError(err)
		if failErr := s.repo.Fail(context.WithoutCancel(ctx), job.ID, "", code, message, s.now().UTC()); failErr != nil { return Job{}, false, errors.Join(err, failErr) }
		failed, findErr := s.repo.FindByID(context.WithoutCancel(ctx), input.UserID, job.ID)
		if findErr != nil { return Job{}, false, errors.Join(err, findErr) }
		return failed, false, nil
	}
	completed := s.now().UTC()
	if err := s.repo.CompleteInfo(context.WithoutCancel(ctx), job.ID, "", work, completed); err != nil { return Job{}, false, err }
	created, err := s.repo.FindByID(ctx, input.UserID, job.ID)
	return created, false, err
}

func (s *Service) CreateDownload(ctx context.Context, input CreateInput) (Job, bool, error) {
	if input.Action == "" { input.Action = "download" }
	if input.Action != "download" && input.Action != "transcribe" && input.Action != "full" { return Job{}, false, ErrInvalidOptions }
	if len(input.LanguageHints) > 8 || len(input.Hotwords) > 100 || !validOptions(input.LanguageHints, 16) || !validOptions(input.Hotwords, 128) { return Job{}, false, ErrInvalidOptions }
	if existing, err := s.findIdempotentJob(ctx, input); !errors.Is(err, ErrNotFound) {
		return existing, err == nil, err
	}
	if input.ActionDisabled {
		return Job{}, false, ErrTaskActionDisabled
	}
	if input.ASRProviderUnavailable {
		return Job{}, false, ErrASRProviderUnavailable
	}
	parsed, err := resolver.ExtractInput(input.ShareText); if err != nil { return Job{}, false, err }
	now := s.now().UTC(); id, err := auth.NewID(now); if err != nil { return Job{}, false, err }
	job := Job{ID: id, UserID: input.UserID, InputText: input.ShareText, InputURL: parsed.URL.String(), Action: input.Action, Status: "queued", Progress: 0, StatusMessage: "等待处理", IdempotencyKey: input.IdempotencyKey, ForceRefresh: input.Force, KeepVideo: input.KeepVideo, LanguageHints: input.LanguageHints, Hotwords: input.Hotwords, ASRProvider: input.ASRProvider, MaxAttempts: 3, CreatedAt: now, UpdatedAt: now}
	if existing, reused, err := s.createJob(ctx, input, job); err != nil || reused {
		return existing, reused, err
	}
	created, err := s.repo.FindByID(ctx, input.UserID, job.ID)
	return created, false, err
}

func (s *Service) findIdempotentJob(ctx context.Context, input CreateInput) (Job, error) {
	existing, err := s.repo.FindByIdempotencyKey(ctx, input.UserID, input.IdempotencyKey)
	if err != nil {
		return Job{}, err
	}
	if existing.InputText != input.ShareText || existing.Action != input.Action || existing.ForceRefresh != input.Force {
		return Job{}, ErrIdempotencyConflict
	}
	if input.Action != "info" && (existing.KeepVideo != input.KeepVideo || existing.ASRProvider != input.ASRProvider ||
		!sameStrings(existing.LanguageHints, input.LanguageHints) || !sameStrings(existing.Hotwords, input.Hotwords)) {
		return Job{}, ErrIdempotencyConflict
	}
	return existing, nil
}

func (s *Service) createJob(ctx context.Context, input CreateInput, job Job) (Job, bool, error) {
	if err := s.repo.CreateJob(ctx, job, input.DailyTaskLimit); err != nil {
		// Another request may have inserted this key since our first lookup.
		existing, findErr := s.findIdempotentJob(ctx, input)
		if findErr == nil || errors.Is(findErr, ErrIdempotencyConflict) {
			return existing, findErr == nil, findErr
		}
		return Job{}, false, err
	}
	return job, false, nil
}

func sameStrings(left, right []string) bool { if len(left) != len(right) { return false }; for index := range left { if left[index] != right[index] { return false } }; return true }
func validOptions(values []string, maxRunes int) bool { for _, value := range values { value = strings.TrimSpace(value); if value == "" || len([]rune(value)) > maxRunes { return false } }; return true }

func (s *Service) Get(ctx context.Context, userID, jobID string) (Job, error) { return s.repo.FindByID(ctx, userID, jobID) }
func (s *Service) GetAny(ctx context.Context, jobID string) (Job, error) { return s.repo.FindAnyByID(ctx, jobID) }
func (s *Service) List(ctx context.Context, input ListInput) (JobPage, error) {
	input.Query = strings.TrimSpace(input.Query)
	if input.Limit <= 0 { input.Limit = 20 }
	if input.Limit > 100 { input.Limit = 100 }
	if input.Offset < 0 { input.Offset = 0 }
	return s.repo.List(ctx, input)
}
// ListAll 供管理员跨用户查询任务；UserID 为空时返回全部用户的任务。
func (s *Service) ListAll(ctx context.Context, input ListInput) (JobPage, error) {
	input.Query = strings.TrimSpace(input.Query)
	if input.Limit <= 0 { input.Limit = 20 }
	if input.Limit > 100 { input.Limit = 100 }
	if input.Offset < 0 { input.Offset = 0 }
	return s.repo.ListAll(ctx, input)
}
func (s *Service) ListDeletedJobOwners(ctx context.Context) ([]DeletedJobOwner, error) {
	return s.repo.ListDeletedJobOwners(ctx)
}

func (s *Service) ListSummaries(ctx context.Context, input ListInput, withOwner bool) (JobSummaryPage, error) {
	input.Query = strings.TrimSpace(input.Query)
	if input.Limit <= 0 {
		input.Limit = 20
	}
	input.Limit = min(input.Limit, 100)
	input.Offset = max(input.Offset, 0)
	return s.repo.ListSummaries(ctx, input, withOwner)
}
func (s *Service) Stats(ctx context.Context) (Stats, error) { return s.repo.Stats(ctx, s.now().UTC()) }
func (s *Service) Delete(ctx context.Context, userID, jobID string) error {
	return s.repo.Delete(ctx, userID, jobID)
}
func (s *Service) DeleteWithFiles(ctx context.Context, userID, jobID string, removeFile func(ownedfiles.File) error) error {
	return s.repo.DeleteWithFiles(ctx, userID, jobID, removeFile)
}
func (s *Service) Cancel(ctx context.Context, userID, jobID string) (Job, error) {
	_, err := s.repo.Cancel(ctx, userID, jobID, s.now().UTC())
	if errors.Is(err, ErrNotCancellable) && s.forceCancel != nil && s.forceCancel(jobID) {
		deadline := time.NewTimer(5*time.Second); defer deadline.Stop(); ticker := time.NewTicker(50*time.Millisecond); defer ticker.Stop()
		for { select { case <-ctx.Done(): return Job{}, ctx.Err(); case <-deadline.C: return Job{}, ErrNotCancellable; case <-ticker.C: current, findErr := s.repo.FindByID(ctx, userID, jobID); if findErr == nil && current.Status == "cancelled" { return current, nil } } }
	}
	if err != nil { return Job{}, err }; return s.repo.FindByID(ctx, userID, jobID)
}
func (s *Service) Retry(ctx context.Context, userID, jobID string) (Job, error) { if err := s.repo.Retry(ctx, userID, jobID, s.now().UTC()); err != nil { return Job{}, err }; return s.repo.FindByID(ctx, userID, jobID) }

func resolverError(err error) (code, message string, terminal bool) {
	switch {
	case errors.Is(err, resolver.ErrInvalidShareLink):
		return "INVALID_SHARE_LINK", "未找到有效的抖音作品链接", true
	case errors.Is(err, resolver.ErrURLNotAllowed):
		return "URL_NOT_ALLOWED", "链接目标不允许访问", true
	case errors.Is(err, resolver.ErrWorkUnavailable):
		return "DOUYIN_WORK_UNAVAILABLE", "作品不存在或不可访问", true
	case errors.Is(err, resolver.ErrResolveTimeout), errors.Is(err, context.DeadlineExceeded):
		return "DOUYIN_RESOLVE_TIMEOUT", "读取作品信息超时，请稍后重试", true
	default:
		return "DOUYIN_RESOLVE_FAILED", "无法解析该作品，请确认链接仍然有效", errors.Is(err, resolver.ErrResolveFailed)
	}
}
