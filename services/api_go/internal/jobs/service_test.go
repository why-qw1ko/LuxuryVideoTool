package jobs

import (
	"context"
	"database/sql"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	"github.com/why-qw1ko/LuxuryVideoTool/services/api_go/internal/auth"
	"github.com/why-qw1ko/LuxuryVideoTool/services/api_go/internal/database"
	ownedfiles "github.com/why-qw1ko/LuxuryVideoTool/services/api_go/internal/files"
	"github.com/why-qw1ko/LuxuryVideoTool/services/api_go/internal/resolver"
)

func TestCreateInfoAndReuseIdempotencyKey(t *testing.T) {
	db, err := database.Open(context.Background(), filepath.Join(t.TempDir(), "jobs.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	users := auth.NewSQLiteRepository(db)
	now := time.Now().UTC()
	if err := users.CreateUser(context.Background(), auth.User{ID: "user-1", UsernameNormalized: "user", DisplayName: "User", PasswordHash: "hash", Role: auth.RoleUser, IsActive: true, CreatedAt: now, UpdatedAt: now}); err != nil {
		t.Fatal(err)
	}
	fake := &resolver.Fake{Work: resolver.Work{DouyinWorkID: "123", Type: "video", CanonicalURL: "https://www.douyin.com/video/123", Title: "标题", ResolverName: "fake", ResolverVersion: resolver.DouyinResolverVersion, ResolvedAt: now}}
	service := NewService(NewSQLiteRepository(db), resolver.NewService(fake, resolver.NewSQLiteCache(db), 6*time.Hour, resolver.DouyinResolverVersion))
	input := CreateInput{UserID: "user-1", ShareText: "https://www.douyin.com/video/123", IdempotencyKey: "key-1"}
	job, reused, err := service.CreateInfo(context.Background(), input)
	if err != nil || reused || job.Status != "completed" || job.Work == nil {
		t.Fatalf("job=%#v reused=%v err=%v", job, reused, err)
	}
	second, reused, err := service.CreateInfo(context.Background(), input)
	if err != nil || !reused || second.ID != job.ID || fake.Calls != 1 {
		t.Fatalf("second=%#v reused=%v calls=%d err=%v", second, reused, fake.Calls, err)
	}
}

// 仅解析（info）：对视频和图文/动图都同步完成、不下载媒体（"仅解析信息"勾选）。
func TestCreateInfoIsParseOnlyForNotes(t *testing.T) {
	db, err := database.Open(context.Background(), filepath.Join(t.TempDir(), "jobs.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	users := auth.NewSQLiteRepository(db)
	now := time.Now().UTC()
	if err := users.CreateUser(context.Background(), auth.User{ID: "user-1", UsernameNormalized: "user", DisplayName: "User", PasswordHash: "hash", Role: auth.RoleUser, IsActive: true, CreatedAt: now, UpdatedAt: now}); err != nil {
		t.Fatal(err)
	}
	noteWork := resolver.Work{
		ID: "work-n", DouyinWorkID: "123", Type: "note", CanonicalURL: "https://www.douyin.com/note/123",
		Title: "图文", Description: "配文", AuthorName: "作者",
		Images: []resolver.Image{{URL: "https://p1.douyinpic.com/a.jpg"}},
		ResolverName: "fake", ResolverVersion: resolver.DouyinResolverVersion, ResolvedAt: now,
	}
	service := NewService(NewSQLiteRepository(db), resolver.NewService(&resolver.Fake{Work: noteWork}, resolver.NewSQLiteCache(db), 6*time.Hour, resolver.DouyinResolverVersion))
	job, reused, err := service.CreateInfo(context.Background(), CreateInput{UserID: "user-1", ShareText: "https://www.douyin.com/note/123", IdempotencyKey: "key-note"})
	if err != nil || reused {
		t.Fatalf("job=%#v reused=%v err=%v", job, reused, err)
	}
	// info 同步完成、仅解析（不下载媒体）
	if job.Status != "completed" {
		t.Fatalf("note info status = %q, want completed (parse-only)", job.Status)
	}
	files, err := NewSQLiteRepository(db).FindFiles(context.Background(), "user-1", job.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(files) != 0 {
		t.Fatalf("parse-only job has files: %#v", files)
	}
	if job.Work == nil || job.Work.Type != "note" || len(job.Work.Images) != 1 {
		t.Fatalf("parse-only work = %#v", job.Work)
	}

	// 同一 key 再次提交 → 复用
	second, reused, err := service.CreateInfo(context.Background(), CreateInput{UserID: "user-1", ShareText: "https://www.douyin.com/note/123", IdempotencyKey: "key-note"})
	if err != nil || !reused || second.ID != job.ID {
		t.Fatalf("second=%#v reused=%v err=%v", second, reused, err)
	}
}

func TestListCompletedDownloadIncludesFiles(t *testing.T) {
	db, err := database.Open(context.Background(), filepath.Join(t.TempDir(), "jobs.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	now := time.Now().UTC()
	users := auth.NewSQLiteRepository(db)
	if err := users.CreateUser(context.Background(), auth.User{ID: "user-1", UsernameNormalized: "user", DisplayName: "User", PasswordHash: "hash", Role: auth.RoleUser, IsActive: true, CreatedAt: now, UpdatedAt: now}); err != nil {
		t.Fatal(err)
	}
	repo := NewSQLiteRepository(db)
	job := Job{ID: "job-1", UserID: "user-1", InputText: "https://www.douyin.com/video/123", InputURL: "https://www.douyin.com/video/123", Action: "download", Status: "queued", IdempotencyKey: "key", MaxAttempts: 3, CreatedAt: now, UpdatedAt: now}
	if err := repo.CreateQueued(context.Background(), job); err != nil {
		t.Fatal(err)
	}
	claimed, err := repo.ClaimNext(context.Background(), "worker", now, time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	work, err := resolver.NewSQLiteCache(db).Save(context.Background(), resolver.Work{ID: "work-1", DouyinWorkID: "123", Type: "video", CanonicalURL: "https://www.douyin.com/video/123", ResolverName: "test", ResolverVersion: resolver.DouyinResolverVersion, ResolvedAt: now})
	if err != nil {
		t.Fatal(err)
	}
	if err := repo.SetResolved(context.Background(), claimed.ID, "worker", work, now); err != nil {
		t.Fatal(err)
	}
	fileRepo := ownedfiles.NewRepository(db)
	file, err := ownedfiles.NewFile(now, "user-1", job.ID, "video", filepath.Join("media", "user-1", job.ID, "video.mp4"), "123.mp4", "video/mp4", "hash", 100, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := fileRepo.Create(context.Background(), file); err != nil {
		t.Fatal(err)
	}
	if err := repo.CompleteDownload(context.Background(), job.ID, "worker", file.ID, now); err != nil {
		t.Fatal(err)
	}
	page, err := repo.List(context.Background(), ListInput{UserID: "user-1", Limit: 10})
	if err != nil {
		t.Fatal(err)
	}
	result, ok := page.Items[0].Result.(map[string]any)
	if !ok {
		t.Fatalf("result = %#v", page.Items[0].Result)
	}
	files, ok := result["files"].([]JobFile)
	if !ok || len(files) != 1 || files[0].ID != file.ID {
		t.Fatalf("files = %#v", result["files"])
	}
}

type countingJobFileQuerier struct {
	db    *sql.DB
	calls int
}

func (q *countingJobFileQuerier) QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error) {
	q.calls++
	return q.db.QueryContext(ctx, query, args...)
}

func TestListBatchesFilesWithoutCrossingPageOrOwner(t *testing.T) {
	ctx := context.Background()
	db, err := database.Open(ctx, filepath.Join(t.TempDir(), "batched-files.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	now := time.Now().UTC().Truncate(time.Millisecond)
	users := auth.NewSQLiteRepository(db)
	for _, id := range []string{"owner", "other"} {
		if err := users.CreateUser(ctx, auth.User{
			ID: id, UsernameNormalized: id, DisplayName: id, PasswordHash: "hash", Role: auth.RoleUser,
			IsActive: true, CreatedAt: now, UpdatedAt: now,
		}); err != nil {
			t.Fatal(err)
		}
	}
	repo := NewSQLiteRepository(db)
	jobs := []Job{
		{ID: "current", UserID: "owner", Status: "completed"},
		{ID: "empty", UserID: "owner", Status: "completed"},
		{ID: "private", UserID: "other", Status: "completed"},
		{ID: "pending", UserID: "owner", Status: "queued"},
		{ID: "outside-page", UserID: "owner", Status: "completed"},
	}
	for index := range jobs {
		job := &jobs[index]
		job.InputText, job.InputURL = "https://www.douyin.com/video/123", "https://www.douyin.com/video/123"
		job.Action, job.IdempotencyKey, job.MaxAttempts = "download", job.ID, 3
		job.CreatedAt, job.UpdatedAt = now.Add(-time.Duration(index)*time.Minute), now
		if job.Status == "completed" {
			job.CompletedAt = &now
		}
		if err := repo.CreateQueued(ctx, *job); err != nil {
			t.Fatal(err)
		}
	}
	files := ownedfiles.NewRepository(db)
	addFile := func(userID, jobID, name string, at time.Time, expires *time.Time) ownedfiles.File {
		t.Helper()
		file, err := ownedfiles.NewFile(at, userID, jobID, "video", filepath.Join("media", userID, jobID, name), name, "video/mp4", "hash", 100, expires)
		if err != nil {
			t.Fatal(err)
		}
		if err := files.Create(ctx, file); err != nil {
			t.Fatal(err)
		}
		return file
	}
	deadline := now.Add(time.Hour)
	second := addFile("owner", "current", "second.mp4", now.Add(2*time.Millisecond), &deadline)
	first := addFile("owner", "current", "first.mp4", now, nil)
	addFile("other", "current", "wrong-owner.mp4", now, nil)
	removed := addFile("owner", "current", "deleted.mp4", now, nil)
	if err := files.MarkDeleted(ctx, removed.ID, now); err != nil {
		t.Fatal(err)
	}
	private := addFile("other", "private", "private.mp4", now, nil)
	addFile("owner", "pending", "unfinished.mp4", now, nil)
	addFile("owner", "outside-page", "outside.mp4", now, nil)

	ownerPage, err := repo.List(ctx, ListInput{UserID: "owner", Limit: 2})
	if err != nil || ownerPage.Total != 4 || len(ownerPage.Items) != 2 || ownerPage.Items[0].ID != "current" || ownerPage.Items[1].ID != "empty" {
		t.Fatalf("owner page=%+v error=%v", ownerPage, err)
	}
	assertFiles := func(job Job, want []string) {
		t.Helper()
		result, ok := job.Result.(map[string]any)
		if !ok {
			t.Fatalf("job %s result=%#v", job.ID, job.Result)
		}
		items, ok := result["files"].([]JobFile)
		if !ok {
			t.Fatalf("job %s files=%#v", job.ID, result["files"])
		}
		var ids []string
		for _, file := range items {
			ids = append(ids, file.ID)
			if file.ID == second.ID && (file.ExpiresAt == nil || !file.ExpiresAt.Equal(deadline)) {
				t.Fatalf("expiry lost in batch: %+v", file)
			}
		}
		if !reflect.DeepEqual(ids, want) || len(want) == 0 && items != nil {
			t.Fatalf("job %s files=%v want=%v", job.ID, ids, want)
		}
	}
	assertFiles(ownerPage.Items[0], []string{first.ID, second.ID})
	assertFiles(ownerPage.Items[1], nil)
	adminPage, err := repo.ListAll(ctx, ListInput{Limit: 4})
	if err != nil || adminPage.Total != 5 || len(adminPage.Items) != 4 {
		t.Fatalf("admin page=%+v error=%v", adminPage, err)
	}
	assertFiles(adminPage.Items[0], []string{first.ID, second.ID})
	assertFiles(adminPage.Items[1], nil)
	assertFiles(adminPage.Items[2], []string{private.ID})
	if adminPage.Items[3].ID != "pending" || adminPage.Items[3].Result != nil {
		t.Fatalf("unfinished job was hydrated: %+v", adminPage.Items[3])
	}
	emptyPage, err := repo.List(ctx, ListInput{UserID: "owner", Limit: 2, Offset: 10})
	if err != nil || emptyPage.Total != 4 || len(emptyPage.Items) != 0 || emptyPage.Items == nil {
		t.Fatalf("empty page=%+v error=%v", emptyPage, err)
	}

	counter := &countingJobFileQuerier{db: db}
	batch, err := findPageJobFiles(ctx, counter, adminPage.Items)
	if err != nil || counter.calls != 1 || len(batch) != 2 || len(batch["current"]) != 2 || len(batch["private"]) != 1 {
		t.Fatalf("batch=%+v calls=%d error=%v", batch, counter.calls, err)
	}
	counter.calls = 0
	if _, err := findPageJobFiles(ctx, counter, []Job{jobs[3]}); err != nil || counter.calls != 0 {
		t.Fatalf("unfinished-only page queried files: calls=%d error=%v", counter.calls, err)
	}
}

func newJobIDSearchRepository(t *testing.T) *SQLiteRepository {
	t.Helper()
	ctx := context.Background()
	db, err := database.Open(ctx, filepath.Join(t.TempDir(), "job-id-search.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	now := time.Now().UTC().Truncate(time.Millisecond)
	users := auth.NewSQLiteRepository(db)
	for _, id := range []string{"owner", "other"} {
		if err := users.CreateUser(ctx, auth.User{
			ID: id, UsernameNormalized: id, DisplayName: id, PasswordHash: "hash", Role: auth.RoleUser,
			IsActive: true, CreatedAt: now, UpdatedAt: now,
		}); err != nil {
			t.Fatal(err)
		}
	}
	repo := NewSQLiteRepository(db)
	items := []Job{
		{ID: "01JADMIN-ALPHA-0001", UserID: "owner", Status: "completed", Action: "download"},
		{ID: "01JADMIN-ALPHA-0002", UserID: "other", Status: "failed", Action: "transcribe"},
		{ID: "01JADMIN-BETA-0003", UserID: "owner", Status: "downloading", Action: "download"},
		{ID: "literal_%\\value", UserID: "owner", Status: "completed", Action: "download"},
		{ID: "literal-AXvalue", UserID: "owner", Status: "completed", Action: "download"},
		{ID: "unrelated", UserID: "other", Status: "queued", Action: "info"},
	}
	for index, job := range items {
		job.InputText, job.InputURL = "https://example.invalid/item", "https://example.invalid/item"
		job.IdempotencyKey, job.MaxAttempts = job.ID, 3
		job.CreatedAt, job.UpdatedAt = now.Add(-time.Duration(index)*time.Minute), now
		if err := repo.CreateQueued(ctx, job); err != nil {
			t.Fatal(err)
		}
	}
	return repo
}

func TestAdminJobIDSearchPreservesFiltersAndLiteralQuery(t *testing.T) {
	repo := newJobIDSearchRepository(t)
	ctx := context.Background()
	tests := []struct {
		name  string
		input ListInput
		ids   []string
		total int
	}{
		{name: "complete ID", input: ListInput{Query: "01JADMIN-ALPHA-0001"}, ids: []string{"01JADMIN-ALPHA-0001"}, total: 1},
		{name: "partial ID", input: ListInput{Query: "ADMIN-ALPHA"}, ids: []string{"01JADMIN-ALPHA-0001", "01JADMIN-ALPHA-0002"}, total: 2},
		{name: "case insensitive ID", input: ListInput{Query: "admin-alpha"}, ids: []string{"01JADMIN-ALPHA-0001", "01JADMIN-ALPHA-0002"}, total: 2},
		{name: "literal percent", input: ListInput{Query: "%"}, ids: []string{"literal_%\\value"}, total: 1},
		{name: "literal underscore", input: ListInput{Query: "_"}, ids: []string{"literal_%\\value"}, total: 1},
		{name: "literal backslash", input: ListInput{Query: "\\"}, ids: []string{"literal_%\\value"}, total: 1},
		{name: "combined literal escapes", input: ListInput{Query: "_%\\"}, ids: []string{"literal_%\\value"}, total: 1},
		{name: "wildcards do not expand", input: ListInput{Query: "%_%"}},
		{name: "SQL text is a literal", input: ListInput{Query: "' OR 1=1 --"}},
		{name: "status filter", input: ListInput{Query: "ADMIN", Status: "failed"}, ids: []string{"01JADMIN-ALPHA-0002"}, total: 1},
		{name: "processing filter", input: ListInput{Query: "ADMIN", Status: "processing"}, ids: []string{"01JADMIN-BETA-0003"}, total: 1},
		{name: "action filter", input: ListInput{Query: "ADMIN", Action: "download"}, ids: []string{"01JADMIN-ALPHA-0001", "01JADMIN-BETA-0003"}, total: 2},
		{name: "owner filter", input: ListInput{Query: "ADMIN", UserID: "owner"}, ids: []string{"01JADMIN-ALPHA-0001", "01JADMIN-BETA-0003"}, total: 2},
		{name: "ID cannot bypass owner filter", input: ListInput{Query: "ALPHA-0002", UserID: "owner"}},
		{name: "combined filters", input: ListInput{Query: "ADMIN", UserID: "owner", Status: "completed", Action: "download"}, ids: []string{"01JADMIN-ALPHA-0001"}, total: 1},
		{name: "pagination and count", input: ListInput{Query: "ADMIN", Limit: 1, Offset: 1}, ids: []string{"01JADMIN-ALPHA-0002"}, total: 3},
		{name: "empty page retains count", input: ListInput{Query: "ADMIN", Limit: 2, Offset: 10}, total: 3},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			input := tt.input
			if input.Limit == 0 {
				input.Limit = 20
			}
			page, err := repo.ListAll(ctx, input)
			if err != nil {
				t.Fatal(err)
			}
			var ids []string
			for _, item := range page.Items {
				ids = append(ids, item.ID)
			}
			if page.Total != tt.total || !reflect.DeepEqual(ids, tt.ids) {
				t.Fatalf("full list IDs=%v total=%d; want IDs=%v total=%d", ids, page.Total, tt.ids, tt.total)
			}
			summary, err := repo.ListSummaries(ctx, input, true)
			if err != nil {
				t.Fatal(err)
			}
			ids = nil
			for _, item := range summary.Items {
				ids = append(ids, item.ID)
			}
			if summary.Total != tt.total || !reflect.DeepEqual(ids, tt.ids) {
				t.Fatalf("summary IDs=%v total=%d; want IDs=%v total=%d", ids, summary.Total, tt.ids, tt.total)
			}
		})
	}
}

func TestPersonalJobIDSearchPreservesScopeAndLiteralQuery(t *testing.T) {
	repo := newJobIDSearchRepository(t)
	ctx := context.Background()
	for _, query := range []string{"01JADMIN-ALPHA-0001", "01JADMIN-ALPHA-0002", "admin-alpha", "ADMIN", "%", "_", "\\", "' OR 1=1 --", "example.invalid"} {
		t.Run(query, func(t *testing.T) {
			input := ListInput{UserID: "owner", Query: query, Limit: 20}
			var want []string
			switch query {
			case "example.invalid":
				want = []string{"01JADMIN-ALPHA-0001", "01JADMIN-BETA-0003", "literal_%\\value", "literal-AXvalue"}
			case "01JADMIN-ALPHA-0001", "admin-alpha":
				want = []string{"01JADMIN-ALPHA-0001"}
			case "ADMIN":
				want = []string{"01JADMIN-ALPHA-0001", "01JADMIN-BETA-0003"}
			case "%", "_", "\\":
				want = []string{"literal_%\\value"}
			}
			page, err := repo.List(ctx, input)
			if err != nil {
				t.Fatal(err)
			}
			var ids []string
			for _, item := range page.Items {
				ids = append(ids, item.ID)
			}
			if page.Total != len(want) || !reflect.DeepEqual(ids, want) {
				t.Fatalf("personal IDs=%v total=%d; want IDs=%v total=%d", ids, page.Total, want, len(want))
			}
			summary, err := repo.ListSummaries(ctx, input, false)
			if err != nil {
				t.Fatal(err)
			}
			ids = nil
			for _, item := range summary.Items {
				ids = append(ids, item.ID)
			}
			if summary.Total != len(want) || !reflect.DeepEqual(ids, want) {
				t.Fatalf("personal summary IDs=%v total=%d; want IDs=%v total=%d", ids, summary.Total, want, len(want))
			}
		})
	}
}
