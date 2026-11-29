package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"github.com/why-qw1ko/LuxuryVideoTool/services/api_go/internal/auth"
	"github.com/why-qw1ko/LuxuryVideoTool/services/api_go/internal/releases"
)

type androidHistoryFixture struct {
	store      *releases.Service
	handler    http.Handler
	adminToken string
	userToken  string
}

func newAndroidHistoryFixture(t *testing.T) androidHistoryFixture {
	t.Helper()
	service, db, closeDB := testAuthService(t)
	t.Cleanup(closeDB)
	store, err := releases.New(db, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	login := func(username string, role auth.Role) string {
		t.Helper()
		if _, err := service.CreateUser(context.Background(), username, username, "HistoryPass!", role); err != nil {
			t.Fatal(err)
		}
		pair, err := service.Login(context.Background(), auth.LoginInput{Username: username, Password: "HistoryPass!", Device: auth.Device{ID: "history-test", Name: "Test", Platform: "android", AppVersion: "1"}})
		if err != nil {
			t.Fatal(err)
		}
		return pair.AccessToken
	}
	return androidHistoryFixture{store: store, handler: New(Dependencies{Auth: service, AndroidReleases: store}),
		adminToken: login("history-admin", auth.RoleAdmin), userToken: login("history-user", auth.RoleUser)}
}

func (fixture androidHistoryFixture) request(t *testing.T, method, path string, body any, token string, status int) *httptest.ResponseRecorder {
	t.Helper()
	response := performJSON(fixture.handler, method, path, body, token)
	if response.Code != status {
		t.Fatalf("%s %s: status=%d want=%d: %s", method, path, response.Code, status, response.Body.String())
	}
	return response
}

func (fixture androidHistoryFixture) state(t *testing.T) releases.State {
	t.Helper()
	state, err := fixture.store.State(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	return state
}

func (fixture androidHistoryFixture) upload(t *testing.T, code int, version string) (releases.State, []byte) {
	t.Helper()
	apk := releaseTestAPK(t, code, version, releases.PackageName)
	state, err := fixture.store.Upload(context.Background(), bytes.NewReader(apk))
	if err != nil {
		t.Fatal(err)
	}
	return state, apk
}

func (fixture androidHistoryFixture) saveNotes(t *testing.T, notes string) releases.State {
	t.Helper()
	state := fixture.state(t)
	state, err := fixture.store.SaveDraft(context.Background(), releases.DraftInput{DraftID: state.Draft.ID,
		VersionCode: state.Draft.VersionCode, VersionName: state.Draft.VersionName, Changelog: notes})
	if err != nil {
		t.Fatal(err)
	}
	return state
}

func (fixture androidHistoryFixture) history(t *testing.T) releases.HistoryPage {
	t.Helper()
	history, err := fixture.store.History(context.Background(), 1, 20)
	if err != nil {
		t.Fatal(err)
	}
	return history
}

func TestAndroidReleaseHistoryDeletionKeepsAPKAndState(t *testing.T) {
	fixture := newAndroidHistoryFixture(t)
	const base = "/api/v1/admin/app/android/history"
	state, firstAPK := fixture.upload(t, 1, "1.0")
	first := *state.Draft
	fixture.saveNotes(t, "首次更新内容")
	fixture.request(t, "POST", "/api/v1/admin/app/android/publish", map[string]any{"draftId": first.ID}, fixture.adminToken, 200)
	fixture.saveNotes(t, "同包重新发布的更新内容")
	fixture.request(t, "POST", "/api/v1/admin/app/android/publish", map[string]any{"draftId": first.ID}, fixture.adminToken, 200)
	state, secondAPK := fixture.upload(t, 2, "1.1")
	second := *state.Draft
	fixture.saveNotes(t, "下一版本完整更新内容")
	fixture.request(t, "POST", "/api/v1/admin/app/android/publish", map[string]any{"draftId": second.ID}, fixture.adminToken, 200)
	history := fixture.history(t)
	if history.Total != 3 || history.Items[0].Release.Changelog != "下一版本完整更新内容" || history.Items[1].Release.Changelog != "同包重新发布的更新内容" || history.Items[2].Release.Changelog != "首次更新内容" {
		t.Fatalf("publication snapshots not preserved: %+v", history)
	}
	sharedPath := base + "/" + strconv.FormatInt(history.Items[1].ID, 10)
	for _, methodPath := range []struct{ method, path string }{{"GET", base}, {"DELETE", sharedPath}} {
		fixture.request(t, methodPath.method, methodPath.path, nil, "", 401)
		fixture.request(t, methodPath.method, methodPath.path, nil, fixture.userToken, 403)
	}
	before := fixture.state(t)
	fixture.request(t, "DELETE", sharedPath, nil, fixture.adminToken, 200)
	fixture.request(t, "DELETE", sharedPath, nil, fixture.adminToken, 404)
	currentPath := base + "/" + strconv.FormatInt(history.Items[0].ID, 10)
	fixture.request(t, "DELETE", currentPath, nil, fixture.adminToken, 200)
	after := fixture.state(t)
	if *after.Release != *before.Release || *after.Draft != *before.Draft {
		t.Fatal("deleting history changed the current release or draft")
	}
	remaining := fixture.history(t)
	if remaining.Total != 1 || remaining.Items[0].ID != history.Items[2].ID || remaining.Items[0].Release.Changelog != "首次更新内容" {
		t.Fatalf("deleting one publication affected another: %+v", remaining)
	}
	for _, download := range []struct {
		path string
		data []byte
	}{{first.DownloadURL, firstAPK}, {second.DownloadURL, secondAPK}} {
		response := fixture.request(t, "GET", download.path, nil, "", 200)
		if !bytes.Equal(response.Body.Bytes(), download.data) {
			t.Fatal("deleting history changed or removed a published APK")
		}
	}
	for _, id := range []string{"0", "-1", "invalid"} {
		fixture.request(t, "DELETE", base+"/"+id, nil, fixture.adminToken, 400)
	}
	fixture.request(t, "DELETE", base+"/999999", nil, fixture.adminToken, 404)
	response := fixture.request(t, "GET", base+"?page=1&pageSize=1", nil, fixture.adminToken, 200)
	var page releases.HistoryPage
	if err := json.Unmarshal(response.Body.Bytes(), &page); err != nil || page.Total != 1 || len(page.Items) != 1 {
		t.Fatalf("history pagination after deletion: %+v %v", page, err)
	}
}

func TestAndroidReleasePublishExpectedState(t *testing.T) {
	fixture := newAndroidHistoryFixture(t)
	const publishPath = "/api/v1/admin/app/android/publish"
	fixture.upload(t, 1, "1.0")
	initial := fixture.saveNotes(t, strings.Repeat("<更>\n", 2500))
	fixture.request(t, "POST", publishPath, map[string]any{"draftId": initial.Draft.ID, "expected": initial}, fixture.adminToken, 200)
	confirmed := fixture.state(t)
	longBody := map[string]any{"draftId": confirmed.Draft.ID, "expected": confirmed}
	encoded, err := json.Marshal(longBody)
	if err != nil || len(encoded) <= 64<<10 {
		t.Fatalf("long changelog fixture does not cover both snapshots: bytes=%d err=%v", len(encoded), err)
	}
	fixture.request(t, "POST", publishPath, longBody, fixture.adminToken, 200)
	confirmed = fixture.state(t)
	fixture.saveNotes(t, "另一管理员修改了同一个草稿")
	fixture.request(t, "POST", publishPath, map[string]any{"draftId": confirmed.Draft.ID, "expected": confirmed}, fixture.adminToken, 409)
	if fixture.history(t).Total != 2 || fixture.state(t).Release.Changelog != confirmed.Release.Changelog {
		t.Fatal("stale draft confirmation published or archived unconfirmed content")
	}
	beforePolicy := fixture.state(t)
	disabled := true
	if _, err := fixture.store.SetPolicy(context.Background(), releases.PolicyInput{ReleaseID: beforePolicy.Release.ID, PushDisabled: &disabled}); err != nil {
		t.Fatal(err)
	}
	fixture.request(t, "POST", publishPath, map[string]any{"draftId": beforePolicy.Draft.ID, "expected": beforePolicy}, fixture.adminToken, 409)
	if fixture.history(t).Total != 2 {
		t.Fatal("stale policy confirmation appended a publication")
	}
	fresh := fixture.state(t)
	fixture.request(t, "POST", publishPath, map[string]any{"draftId": fresh.Draft.ID, "expected": releases.State{Draft: fresh.Draft}}, fixture.adminToken, 409)
	fixture.request(t, "POST", publishPath, map[string]any{"draftId": fresh.Draft.ID, "expected": fresh}, fixture.adminToken, 200)
	published := fixture.state(t)
	if !published.Release.PushDisabled || published.Release.Changelog != "另一管理员修改了同一个草稿" || fixture.history(t).Total != 3 {
		t.Fatal("fresh confirmation did not publish the confirmed notes and active policy")
	}
	fixture.upload(t, 2, "1.1")
	fixture.request(t, "POST", publishPath, map[string]any{"draftId": fresh.Draft.ID, "expected": fresh}, fixture.adminToken, 409)
}
