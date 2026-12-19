// Package ai adds opt-in, bring-your-own-key AI features. The client speaks the
// OpenAI-compatible /chat/completions API, so a user can point it at a cloud
// provider or a local runtime (Ollama, LM Studio). Everything is off unless the
// user configures and enables it.
package ai

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/easly1989/cloudbank/server/internal/netguard"
)

// httpDoer is the subset of *http.Client the client needs; injectable for tests.
type httpDoer interface {
	Do(*http.Request) (*http.Response, error)
}

// client calls an OpenAI-compatible chat endpoint.
type client struct {
	baseURL string
	apiKey  string
	model   string
	// temperature goes with each call; nil sends none (#956).
	temperature *float64
	hc          httpDoer
}

// newClient builds a client for the user's provider. Unless localOK, it can
// reach only the public internet (#543): the URL is the user's, and only an
// administrator may point the server at its own network (Ollama, LM Studio).
func newClient(baseURL, apiKey, model string, hc httpDoer, localOK bool) *client {
	if hc == nil {
		// Free / self-hosted models can be slow to first token, so allow a generous
		// timeout. (Callers on a reverse proxy should keep its read timeout at least
		// this high, or a slow model surfaces as a proxy 5xx instead of a clean app
		// error.)
		c := &http.Client{Timeout: 60 * time.Second}
		if !localOK {
			c.Transport = netguard.Transport()
		}
		hc = c
	}
	return &client{baseURL: strings.TrimRight(baseURL, "/"), apiKey: apiKey, model: model, hc: hc}
}

// withTemperature sets the temperature each call sends; nil sends none.
func (c *client) withTemperature(t *float64) *client {
	c.temperature = t
	return c
}

type chatResponse struct {
	Choices []struct {
		Message struct {
			Content string `json:"content"`
		} `json:"message"`
	} `json:"choices"`
}

// StatusError is a provider's answer that is not a 2xx: only its status.
// Temperature says the request carried one, which recent models refuse.
type StatusError struct {
	Status      int
	Temperature bool
}

// ErrTemperature is a 400 to a request that carried a temperature: recent
// models refuse any (#956), though a 400 may have another cause.
var ErrTemperature = errors.New("ai: the provider refused the request; if the model refuses a temperature, clear it in Settings › AI")

func (e *StatusError) Error() string {
	if e.Status == http.StatusBadRequest && e.Temperature {
		// Logged as is where no one is asked (bank mails), so the hint is here too.
		return "ai: provider returned 400; if the model refuses a temperature, clear it in Settings › AI"
	}
	return fmt.Sprintf("ai: provider returned %d", e.Status)
}

// Unwrap makes a 400 to a request with a temperature an ErrTemperature.
func (e *StatusError) Unwrap() error {
	if e.Status == http.StatusBadRequest && e.Temperature {
		return ErrTemperature
	}
	return nil
}

// chat sends a system+user prompt, with a photo when img is set, and returns
// the assistant's reply text.
func (c *client) chat(ctx context.Context, system, user string, img *Image, maxTokens int) (string, error) {
	var content any = user
	if img != nil {
		content = []map[string]any{
			{"type": "text", "text": user},
			{"type": "image_url", "image_url": map[string]string{
				"url": "data:" + img.Type + ";base64," + base64.StdEncoding.EncodeToString(img.Data),
			}},
		}
	}
	payload := map[string]any{
		"model": c.model,
		"messages": []map[string]any{
			{"role": "system", "content": system},
			{"role": "user", "content": content},
		},
		// 300 is headroom for the entry's full JSON object (amount, direction,
		// date, payee, category, tags, memo) — 64 truncated it and broke JSON
		// parsing; a report asks for more.
		"max_tokens": maxTokens,
	}
	if c.temperature != nil {
		payload["temperature"] = *c.temperature
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return "", err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.baseURL+"/chat/completions", bytes.NewReader(body))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/json")
	if c.apiKey != "" {
		req.Header.Set("Authorization", "Bearer "+c.apiKey)
	}
	resp, err := c.hc.Do(req)
	if errors.Is(err, netguard.ErrNotPublic) {
		return "", ErrLocalURL
	}
	if err != nil {
		return "", err
	}
	defer func() { _ = resp.Body.Close() }()
	// Only the status goes back to the user, never the body: the URL is the
	// user's, so whatever answers it must not be read back through the app (#543).
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", &StatusError{Status: resp.StatusCode, Temperature: c.temperature != nil}
	}
	var out chatResponse
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&out); err != nil {
		return "", errors.New("ai: the provider's reply is not an OpenAI-compatible chat completion")
	}
	if len(out.Choices) == 0 {
		return "", fmt.Errorf("ai: empty response from provider")
	}
	return strings.TrimSpace(out.Choices[0].Message.Content), nil
}
