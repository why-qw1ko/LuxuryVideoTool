package jobs

import (
	"context"
	"errors"
	"os"
	"testing"
	"time"

	ownedfiles "github.com/why-qw1ko/LuxuryVideoTool/services/api_go/internal/files"
)

func newDeletionFixture(t *testing.T) (*SQLiteRepository, *ownedfiles.Storage, ownedfiles.File) {
	t.Helper()
	repo := newJobIDSearchRepository(t)
	storage, err := ownedfiles.NewStorage(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	const userID, jobID = "other", "01JADMIN-ALPHA-0002"
	relative, temporary, final, err := storage.NewTarget(userID, jobID, ".mp4")
	if err != nil {
		t.Fatal(err)
	}
	if err := storage.WriteAtomic(temporary, final, []byte("original video")); err != nil {
		t.Fatal(err)
	}
	file, err := ownedfiles.NewFile(time.Now(), userID, jobID, "video", relative, "video.mp4", "video/mp4", "sha", 14, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := ownedfiles.NewRepository(repo.db).Create(context.Background(), file); err != nil {
		t.Fatal(err)
	}
	if err := repo.BeginStep(context.Background(), Step{ID: "delete-step", JobID: jobID, Name: "resolve", Attempt: 1, Status: "failed", StartedAt: time.Now()}); err != nil {
		t.Fatal(err)
	}
	return repo, storage, file
}

func assertDeletionPreserved(t *testing.T, repo *SQLiteRepository, storage *ownedfiles.Storage, file ownedfiles.File) {
	t.Helper()
	for _, table := range []string{"jobs", "files", "job_steps"} {
		var count int
		column, value := "job_id", file.JobID
		if table == "jobs" {
			column = "id"
		}
		if err := repo.db.QueryRow(`SELECT COUNT(*) FROM `+table+` WHERE `+column+` = ?`, value).Scan(&count); err != nil || count != 1 {
			t.Fatalf("%s count=%d error=%v", table, count, err)
		}
	}
	handle, err := storage.Open(file)
	if err != nil {
		t.Fatalf("original file was removed: %v", err)
	}
	handle.Close()
}

func TestDeleteWithFilesRechecksStateAndOwner(t *testing.T) {
	repo, storage, file := newDeletionFixture(t)
	ctx := context.Background()
	if err := repo.Retry(ctx, file.UserID, file.JobID, time.Now()); err != nil {
		t.Fatal(err)
	}
	for _, test := range []struct {
		name, userID, jobID string
		want                error
	}{
		{"retried task", file.UserID, file.JobID, ErrNotDeletable},
		{"foreign owner", "owner", file.JobID, ErrNotFound},
		{"missing task", file.UserID, "missing", ErrNotFound},
	} {
		t.Run(test.name, func(t *testing.T) {
			called := false
			err := NewService(repo, nil).DeleteWithFiles(ctx, test.userID, test.jobID, func(ownedfiles.File) error {
				called = true
				return nil
			})
			if !errors.Is(err, test.want) || called {
				t.Fatalf("error=%v cleanup called=%v", err, called)
			}
			assertDeletionPreserved(t, repo, storage, file)
		})
	}
}

func TestDeleteWithFilesStopsOnReadSQLAndFirstFileFailure(t *testing.T) {
	for _, failure := range []string{"file query", "job deletion", "file cleanup"} {
		t.Run(failure, func(t *testing.T) {
			repo, storage, file := newDeletionFixture(t)
			ctx := context.Background()
			called := false
			remove := func(ownedfiles.File) error { called = true; return errors.New("filesystem unavailable") }
			switch failure {
			case "file query":
				if _, err := repo.db.Exec(`ALTER TABLE files RENAME TO hidden_files`); err != nil {
					t.Fatal(err)
				}
			case "job deletion":
				if _, err := repo.db.Exec(`CREATE TRIGGER reject_job_deletion BEFORE DELETE ON jobs BEGIN SELECT RAISE(ABORT, 'injected deletion failure'); END`); err != nil {
					t.Fatal(err)
				}
			}
			err := repo.DeleteWithFiles(ctx, file.UserID, file.JobID, remove)
			if err == nil || called != (failure == "file cleanup") {
				t.Fatalf("error=%v cleanup called=%v", err, called)
			}
			if failure == "file cleanup" && !errors.Is(err, ErrFileDeleteFailed) {
				t.Fatalf("cleanup error was not classified: %v", err)
			}
			if failure == "file query" {
				if _, err := repo.db.Exec(`ALTER TABLE hidden_files RENAME TO files`); err != nil {
					t.Fatal(err)
				}
			}
			assertDeletionPreserved(t, repo, storage, file)
		})
	}
}

func TestDeleteWithFilesExcludesRetryAndCommitsAfterClientCancellation(t *testing.T) {
	repo, storage, file := newDeletionFixture(t)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	calls := 0
	err := repo.DeleteWithFiles(ctx, file.UserID, file.JobID, func(item ownedfiles.File) error {
		calls++
		if item.ID != file.ID || item.RelativePath != file.RelativePath || item.Kind != file.Kind || item.UserID != file.UserID {
			t.Fatalf("cleanup got incorrect file: %#v", item)
		}
		retryCtx, stop := context.WithTimeout(context.Background(), 50*time.Millisecond)
		defer stop()
		done := make(chan error, 1)
		go func() { done <- repo.Retry(retryCtx, file.UserID, file.JobID, time.Now()) }()
		select {
		case retryErr := <-done:
			if !errors.Is(retryErr, context.DeadlineExceeded) {
				t.Fatalf("retry entered deletion transaction: %v", retryErr)
			}
		case <-time.After(5 * time.Second):
			t.Fatal("retry did not honor cancellation while deletion held the connection")
		}
		cancel()
		return storage.Remove(item)
	})
	if err != nil || calls != 1 {
		t.Fatalf("delete error=%v cleanup calls=%d", err, calls)
	}
	for _, table := range []string{"jobs", "files", "job_steps"} {
		var count int
		column := "job_id"
		if table == "jobs" {
			column = "id"
		}
		if err := repo.db.QueryRow(`SELECT COUNT(*) FROM `+table+` WHERE `+column+` = ?`, file.JobID).Scan(&count); err != nil || count != 0 {
			t.Fatalf("%s count=%d error=%v", table, count, err)
		}
	}
	if _, err := storage.Open(file); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("physical file survived successful deletion: %v", err)
	}
	if err := repo.Retry(context.Background(), file.UserID, file.JobID, time.Now()); !errors.Is(err, ErrNotFound) {
		t.Fatalf("deleted task could be retried: %v", err)
	}
}

func TestDeleteWithFilesRetriesAfterLaterFileFailure(t *testing.T) {
	repo, storage, first := newDeletionFixture(t)
	ctx := context.Background()
	relative, temporary, final, err := storage.NewTarget(first.UserID, first.JobID, ".mp3")
	if err != nil {
		t.Fatal(err)
	}
	if err := storage.WriteAtomic(temporary, final, []byte("music")); err != nil {
		t.Fatal(err)
	}
	second, err := ownedfiles.NewFile(first.CreatedAt.Add(time.Second), first.UserID, first.JobID, "music", relative, "music.mp3", "audio/mpeg", "sha", 5, nil)
	if err != nil {
		t.Fatal(err)
	}
	files := ownedfiles.NewRepository(repo.db)
	if err := files.Create(ctx, second); err != nil {
		t.Fatal(err)
	}
	failSecond := true
	remove := func(file ownedfiles.File) error {
		if failSecond && file.ID == second.ID {
			return os.ErrPermission
		}
		return storage.Remove(file)
	}
	err = repo.DeleteWithFiles(ctx, first.UserID, first.JobID, remove)
	if !errors.Is(err, ErrFileDeleteFailed) || !errors.Is(err, os.ErrPermission) {
		t.Fatalf("partial cleanup did not report its failure: %v", err)
	}
	if job, err := repo.FindByID(ctx, first.UserID, first.JobID); err != nil || job.Status != "failed" {
		t.Fatalf("failed deletion lost its retryable task: job=%#v error=%v", job, err)
	}
	if remaining, err := files.ListByJob(ctx, first.UserID, first.JobID); err != nil || len(remaining) != 2 {
		t.Fatalf("failed deletion lost file records: files=%#v error=%v", remaining, err)
	}
	if handle, err := storage.Open(first); !errors.Is(err, os.ErrNotExist) {
		if handle != nil {
			handle.Close()
		}
		t.Fatalf("test did not remove the earlier file before the failure: %v", err)
	}
	if handle, err := storage.Open(second); err != nil {
		t.Fatalf("later file was lost on cleanup failure: %v", err)
	} else {
		handle.Close()
	}
	failSecond = false
	if err := repo.DeleteWithFiles(ctx, first.UserID, first.JobID, remove); err != nil {
		t.Fatalf("retry did not tolerate the already missing earlier file: %v", err)
	}
	if _, err := repo.FindByID(ctx, first.UserID, first.JobID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("retry left its task: %v", err)
	}
	if remaining, err := files.ListByJob(ctx, first.UserID, first.JobID); err != nil || len(remaining) != 0 {
		t.Fatalf("retry left file records: files=%#v error=%v", remaining, err)
	}
	if handle, err := storage.Open(second); !errors.Is(err, os.ErrNotExist) {
		if handle != nil {
			handle.Close()
		}
		t.Fatalf("retry left the later file: %v", err)
	}
}
