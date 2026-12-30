package main

import (
	"io"
	"log"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/bluenviron/gortsplib/v5"
	"github.com/bluenviron/gortsplib/v5/pkg/description"
)

func TestRefuseUnsecuredDaemon(t *testing.T) {
	t.Setenv("RING_CONTROL_KEY", "test")
	t.Setenv("RING_RTSP_USER", "reader")
	t.Setenv("RING_RTSP_PASS", "test")
	if runDaemon(log.New(io.Discard, "", 0), "", ":8554", "", "", "") == nil {
		t.Fatal("wildcard listener allowed")
	}
	t.Setenv("RING_RTSP_PASS", "")
	if runDaemon(log.New(io.Discard, "", 0), "", "127.0.0.1:8554", "", "", "") == nil {
		t.Fatal("anonymous listener allowed")
	}
}

func TestPrivateEventPublisher(t *testing.T) {
	var activated atomic.Int32
	addr := "127.0.0.1:18990"
	s := startTestServer(t, addr, "viewer", "private", &activated)
	ss := s.addForTest("cam_event")
	ss.publishKey = "once"
	if v := describe(t, addr, "cam_event"); !strings.Contains(v, "401") {
		t.Fatalf("anonymous DESCRIBE: %s", v)
	}
	publish := func(url string) error {
		pub := &gortsplib.Client{}
		err := pub.StartRecording(url, &description.Session{Medias: testMedias()})
		if err == nil {
			t.Cleanup(pub.Close)
		}
		return err
	}
	if publish("rtsp://"+addr+"/cam_event") == nil {
		t.Fatal("anonymous publish accepted")
	}
	if publish("rtsp://viewer:private@"+addr+"/cam_event") == nil {
		t.Fatal("reader published")
	}
	url := s.loopbackURL("cam_event", "once")
	if strings.Contains(url, "private") {
		t.Fatal("reader secret in publisher command")
	}
	if err := publish(url); err != nil {
		t.Fatal(err)
	}
	if publish(url) == nil {
		t.Fatal("publisher key reused")
	}
}
