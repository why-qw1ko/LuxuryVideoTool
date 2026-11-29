package resolver

import (
	"net"
	"testing"
)

func TestExtractInput(t *testing.T) {
	cases := []struct {
		text     string
		id       string
		workType string
	}{
		{"复制打开抖音 https://evil.example/x 再看 https://www.douyin.com/note/1234567890/?x=1", "1234567890", "note"},
		{"https://www.iesdouyin.com/share/video/2222222222222222222/", "2222222222222222222", "video"},
		{"https://www.iesdouyin.com/share/note/3333333333333333333/?region=CN", "3333333333333333333", "note"},
		{"https://www.iesdouyin.com/share/slides/4444444444444444444/?is_slides=1", "4444444444444444444", "note"},
		{"https://www.douyin.com/video/5555555555555555555", "5555555555555555555", "video"},
		{"https://www.douyin.com/?modal_id=6666666666666666666", "6666666666666666666", "video"},
		{"https://www.douyin.com/user/example?from_tab_name=main&modal_id=7777777777777777777", "7777777777777777777", "video"},
		{"https://www.douyin.com/note/8888888888888888888?modal_id=9999999999999999999", "8888888888888888888", "note"},
	}
	for _, c := range cases {
		input, err := ExtractInput(c.text)
		if err != nil { t.Fatalf("%q: %v", c.text, err) }
		if input.WorkID != c.id || input.WorkType != c.workType { t.Fatalf("%q: input = %#v, want id=%s type=%s", c.text, input, c.id, c.workType) }
	}
}

func TestExtractInputRejectsHTTPAndLookalikeHost(t *testing.T) {
	for _, value := range []string{"http://www.douyin.com/video/1", "https://www.douyin.com.evil.test/video/1", "https://localhost/video/1"} {
		if _, err := ExtractInput(value); err != ErrInvalidShareLink { t.Fatalf("%q: err = %v", value, err) }
	}
}

func TestExtractInputSkipsMalformedWorkLinks(t *testing.T) {
	for _, value := range []string{
		"https://www.douyin.com/", "https://v.douyin.com/", "https://www.douyin.com/video/abc",
		"https://www.douyin.com/note", "https://www.iesdouyin.com/share/slides/abc",
		"https://www.douyin.com/?modal_id=invalid", "https://www.douyin.com/?modal_id=-123",
		"https://www.douyin.com/?modal_id=123%2F456",
	} {
		if _, err := ExtractInput(value); err != ErrInvalidShareLink {
			t.Errorf("ExtractInput(%q) error = %v", value, err)
		}
	}
	input, err := ExtractInput("https://www.douyin.com/video/invalid https://v.douyin.com/valid-short-link/")
	if err != nil || input.URL.Host != "v.douyin.com" {
		t.Fatalf("ExtractInput() = %+v, %v", input, err)
	}
}

func TestPublicIP(t *testing.T) {
	for _, value := range []string{"127.0.0.1", "10.0.0.1", "169.254.169.254", "::1", "fc00::1"} {
		if PublicIP(net.ParseIP(value)) { t.Fatalf("%s must be blocked", value) }
	}
	if !PublicIP(net.ParseIP("8.8.8.8")) { t.Fatal("public address was blocked") }
}
