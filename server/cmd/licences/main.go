// Command licences writes the licences of everything in one build to a file that
// the server gives to anyone: /licences.txt. It fails on a licence that is not
// allowed below. Run it in server/, after `npm ci` and the web build:
//
//	go run ./cmd/licences [-version X.Y.Z] [-android FOLDER]
//
// -android is for the server inside the Android app. The folder has the POM of
// each library in the app, from Gradle's task licencePoms.
package main

import (
	"bytes"
	"crypto/sha256"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"encoding/xml"
	"errors"
	"flag"
	"fmt"
	"io"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
)

const (
	dist         = "internal/webui/dist"
	publicDomain = "Public domain"
)

// allowed has the licences that may be in a program under the AGPL-3.0. Add one
// only after checking that: https://www.gnu.org/licenses/license-list.html
var allowed = map[string]bool{
	"0BSD":             true,
	"Apache-2.0":       true, // with version 3 of the GNU licences only, which the AGPL-3.0 is
	"BSD-2-Clause":     true,
	"BSD-3-Clause":     true,
	"ISC":              true,
	"MIT":              true,
	"(MIT OR CC0-1.0)": true, // CloudBank takes the MIT
	"OFL-1.1":          true, // fonts: files next to the program, not part of it
	publicDomain:       true,
}

// shippedDevPackages are only needed to build the web app, but their code goes
// into its service worker.
var shippedDevPackages = []string{
	"idb", "workbox-core", "workbox-expiration", "workbox-precaching", "workbox-routing", "workbox-strategies",
}

// notInProgram are licence files about something else in the module.
var notInProgram = map[string]bool{
	"modernc.org/memory/LICENSE-LOGO":         true,
	"modernc.org/sqlite/LICENSE-3RD-PARTY.md": true, // mostly its tools and tests; the rest is listed here by itself
}

// reviewed has files that were read by a person, by their SHA-256. A new version
// of such a file has to be read again.
var reviewed = map[string][]string{
	// modernc.org/libc: Go, musl and two small ones. All of it is as free as these.
	"f597097efe3d97021f89170746bd3a0fb9a8b6fb26b82043ed68a4e0283bee6c": {"BSD-2-Clause", "BSD-3-Clause", "MIT"},
}

const mitText = `Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`

const sqliteText = `The author disclaims copyright to this source code. In place of a legal
notice, here is a blessing:

    May you do good and not evil.
    May you find forgiveness for yourself and forgive others.
    May you share freely, never taking more than you give.

All of the code and documentation in SQLite has been dedicated to the public
domain by the authors: https://sqlite.org/copyright.html
`

//go:embed apache-2.0.txt
var apacheText string

// known has the words of each licence that a Go module may have, because a
// module does not say which one it is.
var known = map[string]*regexp.Regexp{
	"MIT":          regexp.MustCompile(words(mitText)),
	"Apache-2.0":   regexp.MustCompile(words(strings.Split(apacheText, "APPENDIX:")[0]) + "( appendix .* limitations under the license)?"),
	"BSD-2-Clause": regexp.MustCompile(bsdTerms + bsdEnd),
	"BSD-3-Clause": regexp.MustCompile(bsdTerms + "neither the names? of .{1,80} may be used to endorse or promote products derived from this software without specific prior written permission " + bsdEnd),
	"ISC": regexp.MustCompile("permission to use copy modify and( or)? distribute this software for any purpose with or without fee is hereby granted provided that the above copyright notice and this permission notice appear in all copies " +
		"the software is provided as is and the authors? disclaims? all warranties .{1,500} in connection with the use or performance of this software"),
	publicDomain: regexp.MustCompile("sqlite is public domain all of the code and documentation in sqlite has been dedicated to the public domain by the authors .*"),
}

const (
	bsdTerms = "redistribution and use in source and binary forms with or without modification are permitted provided that the following conditions are met " +
		"redistributions of source code must retain the above copyright notice this list of conditions and the following disclaimer " +
		"redistributions in binary form must reproduce the above copyright notice this list of conditions and the following disclaimer in the documentation and or other materials provided with the distribution "
	bsdEnd = "this software is provided by .{1,80} as is and any express or implied warranties .{1,900} even if advised of the possibility of such damage"
)

var notLetters = regexp.MustCompile(`[^a-z]+`)

func words(text string) string {
	return strings.TrimSpace(notLetters.ReplaceAllString(strings.ToLower(text), " "))
}

// identify names the licences in the file. Besides the licence it may have only a
// title and who has the copyright: more could be a condition of its own.
func identify(file string, text []byte) []string {
	sum := sha256.Sum256(text)
	if ids := reviewed[hex.EncodeToString(sum[:])]; ids != nil {
		return ids
	}
	all := words(string(text))
	for id, licence := range known {
		if at := licence.FindStringIndex(all); at != nil && len(strings.Fields(all[:at[0]]+" "+all[at[1]:])) <= 40 {
			return []string{id}
		}
	}
	return []string{"unknown, in " + file}
}

// part is something in the build that others made.
type part struct {
	name  string
	ids   []string
	texts []string
}

var (
	licenceFile = regexp.MustCompile(`(?i)^(licen[cs]e|copying)([-.].+)?$`)
	noticeFile  = regexp.MustCompile(`(?i)^(notice|patents|copyrightnotice)([-.].+)?$`)
	codeFile    = regexp.MustCompile(`\.(go|m?js|ts)$`)
)

// files reads the licence files and the notices in a folder.
func files(dir string) (licences, notices map[string][]byte, err error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, nil, err
	}
	licences, notices = map[string][]byte{}, map[string][]byte{}
	for _, e := range entries {
		name := e.Name()
		into := licences
		if noticeFile.MatchString(name) {
			into = notices
		} else if !licenceFile.MatchString(name) {
			continue
		}
		if e.IsDir() || codeFile.MatchString(name) {
			continue
		}
		if into[name], err = os.ReadFile(filepath.Join(dir, name)); err != nil {
			return nil, nil, err
		}
	}
	return licences, notices, nil
}

func (p *part) add(texts map[string][]byte) {
	for _, name := range slices.Sorted(maps.Keys(texts)) {
		p.texts = append(p.texts, string(texts[name]))
	}
}

// goModules finds what is compiled into the server, and Go itself.
func goModules(android bool) ([]part, error) {
	cmd := exec.Command("go", "list", "-deps", "-json=Dir,Module", "./cmd/cloudbank")
	cmd.Env = append(os.Environ(), "GOOS=linux", "GOARCH=amd64", "CGO_ENABLED=0")
	if android {
		cmd.Env = append(os.Environ(), "GOOS=android", "GOARCH=arm64", "CGO_ENABLED=1")
	}
	cmd.Stderr = os.Stderr
	list, err := cmd.Output()
	if err != nil {
		return nil, fmt.Errorf("go list: %w", err)
	}
	root, err := exec.Command("go", "env", "GOROOT").Output()
	if err != nil {
		return nil, fmt.Errorf("go env: %w", err)
	}
	// The folders to look in, from each package up to its module: a part of a
	// module can have a licence of its own.
	folders := map[string]map[string]string{"Go": {strings.TrimSpace(string(root)): "Go"}}
	for d := json.NewDecoder(bytes.NewReader(list)); ; {
		var p struct {
			Dir    string
			Module *struct {
				Path, Version, Dir string
				Main               bool
			}
		}
		if err := d.Decode(&p); errors.Is(err, io.EOF) {
			break
		} else if err != nil {
			return nil, err
		}
		if p.Module == nil || p.Module.Main {
			continue
		}
		name := p.Module.Path + " " + p.Module.Version
		if folders[name] == nil {
			folders[name] = map[string]string{p.Module.Dir: p.Module.Path}
		}
		for dir := p.Dir; len(dir) > len(p.Module.Dir); dir = filepath.Dir(dir) {
			folders[name][dir] = p.Module.Path
		}
	}
	var parts []part
	for name, dirs := range folders {
		p := part{name: name}
		for _, dir := range slices.Sorted(maps.Keys(dirs)) {
			licences, notices, err := files(dir)
			if err != nil {
				return nil, err
			}
			for file, text := range licences {
				if notInProgram[dirs[dir]+"/"+file] {
					delete(licences, file)
					continue
				}
				p.ids = append(p.ids, identify(filepath.Join(dir, file), text)...)
			}
			p.add(licences)
			p.add(notices)
		}
		parts = append(parts, p)
	}
	return parts, nil
}

// npmPackages finds what the web app may contain: all that it needs to run.
func npmPackages(web string) ([]part, error) {
	var lock struct {
		Packages map[string]struct{ Dev, DevOptional bool }
	}
	if err := readJSON(filepath.Join(web, "package-lock.json"), &lock); err != nil {
		return nil, err
	}
	dirs := make([]string, 0, len(lock.Packages))
	for dir, p := range lock.Packages {
		if dir != "" && !p.Dev && !p.DevOptional {
			dirs = append(dirs, dir)
		}
	}
	for _, name := range shippedDevPackages {
		dirs = append(dirs, "node_modules/"+name)
	}
	scripts, err := filepath.Glob(filepath.Join(dist, "*.js"))
	if err != nil {
		return nil, err
	}
	for _, path := range scripts {
		script, err := os.ReadFile(path)
		if err != nil {
			return nil, err
		}
		if name := unlisted(script); name != "" {
			return nil, fmt.Errorf("%s contains %s: add it to shippedDevPackages", path, name)
		}
	}
	var parts []part
	for _, dir := range dirs {
		dir = filepath.Join(web, dir)
		var pkg struct {
			Name, Version, License string
			Author                 any
		}
		if err := readJSON(filepath.Join(dir, "package.json"), &pkg); err != nil {
			return nil, err
		}
		p := part{name: pkg.Name + " " + pkg.Version, ids: []string{pkg.License}}
		licences, notices, err := files(dir)
		if err != nil {
			return nil, err
		}
		p.add(licences)
		p.add(notices)
		// ECharts has what it took from others in here.
		if more, _, err := files(filepath.Join(dir, "licenses")); err == nil {
			p.add(more)
		}
		if author, ok := pkg.Author.(string); ok && len(p.texts) == 0 && pkg.License == "MIT" {
			p.texts = []string{"MIT License\n\nCopyright (c) " + author + "\n\n" + mitText}
		}
		parts = append(parts, p)
	}
	return parts, nil
}

// unlisted finds a part of Workbox in the service worker that is not in
// shippedDevPackages. Each part leaves its name there, as in "workbox:core:7.4.0".
func unlisted(script []byte) string {
	for _, m := range regexp.MustCompile(`workbox:([a-z-]+):\d`).FindAllSubmatch(script, -1) {
		if name := "workbox-" + string(m[1]); !slices.Contains(shippedDevPackages, name) {
			return name
		}
	}
	return ""
}

func readJSON(path string, into any) error {
	data, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	if err := json.Unmarshal(data, into); err != nil {
		return fmt.Errorf("%s: %w", path, err)
	}
	return nil
}

// gradleLibraries reads the POMs of what Gradle puts in the app.
func gradleLibraries(dir string) ([]part, error) {
	poms, err := filepath.Glob(filepath.Join(dir, "*.pom"))
	if err != nil || len(poms) == 0 {
		return nil, fmt.Errorf("no POM in %s: run Gradle's task licencePoms first (%v)", dir, err)
	}
	var parts []part
	for _, path := range poms {
		data, err := os.ReadFile(path)
		if err != nil {
			return nil, err
		}
		type of struct {
			Group   string `xml:"groupId"`
			Version string `xml:"version"`
		}
		var pom struct {
			of
			Artifact string `xml:"artifactId"`
			Parent   of     `xml:"parent"`
			Licences []struct {
				Name string `xml:"name"`
				URL  string `xml:"url"`
			} `xml:"licenses>license"`
		}
		if err := xml.Unmarshal(data, &pom); err != nil {
			return nil, fmt.Errorf("%s: %w", path, err)
		}
		if pom.Group == "" {
			pom.Group = pom.Parent.Group
		}
		if pom.Version == "" {
			pom.Version = pom.Parent.Version
		}
		p := part{name: pom.Group + ":" + pom.Artifact + " " + pom.Version}
		for _, l := range pom.Licences {
			id := l.Name
			if strings.Contains(l.URL, "apache.org/licenses/LICENSE-2.0") {
				id = "Apache-2.0"
			}
			p.ids = append(p.ids, id)
		}
		if p.name == "com.google.guava:listenablefuture 1.0" { // its POM leaves it to that of Guava
			p.ids = []string{"Apache-2.0"}
		}
		if slices.Contains(p.ids, "Apache-2.0") {
			p.texts = []string{apacheText}
		}
		parts = append(parts, p)
	}
	return parts, nil
}

// check refuses what is not known to be allowed, all of it at once.
func check(parts []part) error {
	var errs []error
	for _, p := range parts {
		if len(p.ids) == 0 {
			errs = append(errs, fmt.Errorf("%s: no licence found", p.name))
		}
		for _, id := range p.ids {
			if !allowed[id] {
				errs = append(errs, fmt.Errorf("%s: the licence %q is not allowed", p.name, id))
			}
		}
		if len(p.texts) == 0 {
			errs = append(errs, fmt.Errorf("%s: no text of its licence", p.name))
		}
	}
	return errors.Join(errs...)
}

// write puts the parts with the same text together.
func write(own, version string, parts []part) string {
	const line = "\n================================================================================\n"
	source := "https://github.com/easly1989/cloudbank"
	if n := regexp.MustCompile(`^v?(\d+\.\d+\.\d+)$`).FindStringSubmatch(version); n != nil {
		source += "/tree/v" + n[1]
	}
	names := map[string][]string{}
	for _, p := range parts {
		slices.Sort(p.ids)
		text := strings.Join(p.texts, "\n----------\n\n")
		names[text] = append(names[text], p.name+" ("+strings.Join(slices.Compact(p.ids), ", ")+")")
	}
	var sections []string
	for text, of := range names {
		slices.Sort(of)
		sections = append(sections, strings.Join(slices.Compact(of), "\n")+"\n\n"+strings.TrimSpace(text)+"\n")
	}
	slices.Sort(sections)
	return "CloudBank is free software under the AGPL-3.0, whose text comes first.\nSource code: " + source +
		"\n\nAfter it comes what CloudBank contains from others, with their licences.\n" + line + "\n" +
		strings.TrimSpace(own) + "\n" + line + "\n" + strings.Join(sections, line+"\n")
}

func run() error {
	version := flag.String("version", "", "the version, for the link to its source code")
	android := flag.String("android", "", "for the server in the Android app: the folder with the POMs")
	flag.Parse()

	own, err := os.ReadFile("../LICENSE")
	if err != nil {
		return err
	}
	parts, err := goModules(*android != "")
	if err != nil {
		return err
	}
	packages, err := npmPackages("../web")
	if err != nil {
		return err
	}
	parts = append(append(parts, packages...), part{"SQLite", []string{publicDomain}, []string{sqliteText}})
	if *android != "" {
		libraries, err := gradleLibraries(*android)
		if err != nil {
			return err
		}
		parts = append(parts, libraries...)
	}
	if err := check(parts); err != nil {
		return err
	}
	fmt.Printf("licences of %d parts\n", len(parts))
	return os.WriteFile(dist+"/licences.txt", []byte(write(string(own), *version, parts)), 0o644)
}

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
