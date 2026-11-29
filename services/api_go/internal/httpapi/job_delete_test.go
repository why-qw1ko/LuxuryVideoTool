package httpapi

import (
	"context"
	"errors"
	"net/http"
	"os"
	"strings"
	"testing"

	"github.com/why-qw1ko/LuxuryVideoTool/services/api_go/internal/auth"
	ownedfiles "github.com/why-qw1ko/LuxuryVideoTool/services/api_go/internal/files"
	"github.com/why-qw1ko/LuxuryVideoTool/services/api_go/internal/jobs"
)

func TestJobDeletionCleansOwnedFilesAndPreservesRejectedTasks(t *testing.T) {
	f := newArchiveDownloadFixture(t)
	ctx := context.Background()
	admin, err := f.deps.Auth.CreateUser(ctx, "delete-admin", "Admin", "AdminPass!", auth.RoleAdmin)
	if err != nil {
		t.Fatal(err)
	}
	pair, err := f.deps.Auth.Login(ctx, auth.LoginInput{
		Username: admin.UsernameNormalized, Password: "AdminPass!",
		Device: auth.Device{ID: "delete-test", Name: "PC", Platform: "windows", AppVersion: "1"},
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, test := range []struct {
		name, prefix, owner, token, status, errorCode string
		want                                          int
		invalidPath                                   bool
	}{
		{"personal", "/api/v1/jobs/", f.ownerID, f.ownerToken, "completed", "", http.StatusOK, false},
		{"administrator", "/api/v1/admin/jobs/", f.otherID, pair.AccessToken, "failed", "", http.StatusOK, false},
		{"active", "/api/v1/jobs/", f.ownerID, f.ownerToken, "downloading", "JOB_NOT_DELETABLE", http.StatusConflict, false},
		{"admin-active", "/api/v1/admin/jobs/", f.otherID, pair.AccessToken, "queued", "JOB_NOT_DELETABLE", http.StatusConflict, false},
		{"foreign", "/api/v1/jobs/", f.otherID, f.ownerToken, "completed", "JOB_NOT_FOUND", http.StatusNotFound, false},
		{"not-admin", "/api/v1/admin/jobs/", f.ownerID, f.ownerToken, "completed", "FORBIDDEN", http.StatusForbidden, false},
		{"cleanup-failure", "/api/v1/jobs/", f.ownerID, f.ownerToken, "cancelled", "FILE_DELETE_FAILED", http.StatusInternalServerError, true},
		{"admin-cleanup-failure", "/api/v1/admin/jobs/", f.otherID, pair.AccessToken, "completed", "FILE_DELETE_FAILED", http.StatusInternalServerError, true},
	} {
		t.Run(test.name, func(t *testing.T) {
			jobID := "delete-" + test.name
			f.addJob(t, jobID, test.owner, test.status)
			file := f.addFile(t, jobID, test.owner, "image", "photo.jpg", []byte("photo"), nil)
			thumbnailPath, err := f.deps.Storage.Resolve(file.Thumbnail().RelativePath)
			if err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(thumbnailPath, []byte("thumbnail"), 0o600); err != nil {
				t.Fatal(err)
			}
			if test.invalidPath {
				if _, err := f.db.Exec(`UPDATE files SET relative_path = ? WHERE id = ?`, "../outside-"+file.ID, file.ID); err != nil {
					t.Fatal(err)
				}
			}
			response := performJSON(f.handler, http.MethodDelete, test.prefix+jobID, nil, test.token)
			if response.Code != test.want || (test.errorCode != "" && !strings.Contains(response.Body.String(), test.errorCode)) {
				t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
			}
			_, jobErr := f.repo.FindByID(ctx, test.owner, jobID)
			_, fileErr := f.deps.Files.FindOwned(ctx, test.owner, file.ID)
			handle, physicalErr := f.deps.Storage.Open(file)
			if handle != nil {
				handle.Close()
			}
			_, thumbnailErr := os.Stat(thumbnailPath)
			if test.want == http.StatusOK {
				if !errors.Is(jobErr, jobs.ErrNotFound) || !errors.Is(fileErr, ownedfiles.ErrNotFound) || !errors.Is(physicalErr, os.ErrNotExist) || !errors.Is(thumbnailErr, os.ErrNotExist) {
					t.Fatalf("successful deletion left data: job=%v file=%v physical=%v thumbnail=%v", jobErr, fileErr, physicalErr, thumbnailErr)
				}
			} else if jobErr != nil || fileErr != nil || physicalErr != nil || thumbnailErr != nil {
				t.Fatalf("rejected deletion removed data: job=%v file=%v physical=%v thumbnail=%v", jobErr, fileErr, physicalErr, thumbnailErr)
			}
		})
	}
	for _, file := range f.media {
		handle, err := f.deps.Storage.Open(file)
		if err != nil {
			t.Fatalf("unrelated task file was removed: %v", err)
		}
		handle.Close()
	}
}
