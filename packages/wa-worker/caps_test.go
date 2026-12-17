package main

import (
	"testing"
	"time"
)

func TestDailyCapWarmsUp(t *testing.T) {
	now := time.Date(2026, 9, 25, 12, 0, 0, 0, time.UTC)
	day := func(n int) *time.Time { t := now.Add(-time.Duration(n) * 24 * time.Hour); return &t }
	cases := []struct {
		name  string
		first *time.Time
		want  int
	}{
		{"never paired counts as day zero", nil, 40},
		{"first day", day(0), 40},
		{"day three", day(3), 80},
		{"second week", day(8), 150},
		{"settled line", day(40), 300},
	}
	for _, c := range cases {
		if got := dailyCap(c.first, now); got != c.want {
			t.Errorf("%s: got %d, want %d", c.name, got, c.want)
		}
	}
}

func TestReplyWindow(t *testing.T) {
	noteInbound("m1", "905551112233", "", "123456789012345")
	if !isReply("m1", "905551112233") || !isReply("m1", "123456789012345") {
		t.Fatal("a chat that just wrote should count as a reply, by phone or LID")
	}
	if isReply("m2", "905551112233") {
		t.Fatal("replies are per merchant")
	}
	if isReply("m1", "") {
		t.Fatal("an empty id must never match")
	}
}

func TestUntilUTCMidnight(t *testing.T) {
	now := time.Date(2026, 9, 25, 23, 0, 0, 0, time.UTC)
	if got := untilUTCMidnight(now); got != time.Hour {
		t.Fatalf("got %v", got)
	}
}

func TestCapRetryWaitsForTheSendWindow(t *testing.T) {
	// 15:00 in Istanbul (12:00 UTC): the cap resets at 00:00 UTC (03:00 local),
	// the first send goes at 09:00 local (06:00 UTC) the next day.
	now := time.Date(2026, 12, 17, 12, 0, 0, 0, time.UTC)
	got := now.Add(capRetryAfter(now)).UTC()
	want := time.Date(2026, 12, 18, 6, 0, 0, 0, time.UTC)
	if !got.Equal(want) {
		t.Fatalf("resume at %s, want %s", got, want)
	}

	// 23:30 local (20:30 UTC) is still the same UTC day.
	now = time.Date(2026, 12, 31, 20, 30, 0, 0, time.UTC)
	got = now.Add(capRetryAfter(now)).UTC()
	want = time.Date(2027, 1, 1, 6, 0, 0, 0, time.UTC)
	if !got.Equal(want) {
		t.Fatalf("resume at %s, want %s", got, want)
	}
}

func TestSendWindowAtOrAfter(t *testing.T) {
	inside := time.Date(2026, 12, 17, 10, 0, 0, 0, time.UTC) // 13:00 local
	if got := sendWindowAtOrAfter(inside); !got.Equal(inside) {
		t.Fatalf("inside the window moved to %s", got)
	}
	late := time.Date(2026, 12, 17, 17, 0, 0, 0, time.UTC) // 20:00 local
	if got, want := sendWindowAtOrAfter(late).UTC(), time.Date(2026, 12, 18, 6, 0, 0, 0, time.UTC); !got.Equal(want) {
		t.Fatalf("got %s, want %s", got, want)
	}
}
