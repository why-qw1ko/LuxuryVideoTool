package releases

import (
	"strings"
	"testing"
)

func TestBrowserDownloadURLValidation(t *testing.T) {
	for _, value := range []string{"", "https://downloads.example/app.apk", "http://localhost:8080/download?channel=android", "https://127.0.0.1/app.apk", "http://localhost:0/download", "https://[::1]/app.apk", "https://xn--bcher-kva.example/app.apk#download", "https://downloads.example/app.apk?file=a%20b.apk", "https://downloads.example/%5Bapp%5D.apk?channels[]=android#download[]", "https://downloads.example/安装包.apk"} {
		if !validBrowserDownloadURL(value) {
			t.Errorf("valid browser URL rejected: %q", value)
		}
	}
	for _, value := range []string{"ftp://downloads.example/app.apk", "https:app.apk", "https:///app.apk", "https://user@downloads.example/app.apk", "https://downloads.example/\t.apk", "https://downloads.example/\u007f.apk", "https://downloads.example/with space.apk", "https://downloads.example/app%ZZ.apk", "https://downloads.example/app.apk?bad=%ZZ", "https://downloads.example/{app}.apk", "https://downloads.example/[app].apk", "https://bad_host/app.apk", "https://.example/app.apk", "https://example..com/app.apk", "https://example.com:bad/app.apk", "https://example.com:65536/app.apk", "https://127.0.0.1:99999/app.apk", "https://example.com:/app.apk", "https://" + strings.Repeat("a", 64) + ".example/app.apk", "https://downloads.example/" + strings.Repeat("a", 2048)} {
		if validBrowserDownloadURL(value) {
			t.Errorf("invalid browser URL accepted: %q", value)
		}
	}
}
