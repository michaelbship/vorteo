// Package banner renders the Vorteo Matrix collider header shared with the main Vorteo CLI installer.
package banner

import (
	"fmt"
	"math"
	"os"
	"os/exec"
	"strconv"
	"strings"
)

var wordmark = []string{
	"                                                                                ",
	`8b           d8  ,ad8888ba,   88888888ba 888888888888 88888888888 ,ad8888ba,    `,
	"`8b         d8' d8\"'    `\"8b  88      \"8b     88      88         d8\"'    `\"8b   ",
	" `8b       d8' d8'        `8b 88      ,8P     88      88        d8'        `8b  ",
	"  `8b     d8'  88          88 88aaaaaa8P'     88      88aaaaa   88          88  ",
	`   ` + "`8b   d8'   88          88 88\"\"\"\"88'       88      88\"\"\"\"\"   88          88  ",
	"    `8b d8'    Y8,        ,8P 88    `8b       88      88        Y8,        ,8P  ",
	"     `888'      Y8a.    .a8P  88     `8b      88      88         Y8a.    .a8P   ",
	"      `8'        `\"Y8888Y\"'   88      `8b     88      88888888888 `\"Y8888Y\"'",
}

var compactWordmark = []string{
	"1   1  111  1111  11111 11111  111 ",
	"1   1 1   1 1   1   1   1     1   1",
	"1   1 1   1 1111    1   1111  1   1",
	" 1 1  1   1 1 1     1   1     1   1",
	"  1    111  1  1    1   11111  111 ",
}

var ansiBands = []string{
	"\x1b[0m",
	"\x1b[38;5;22m",
	"\x1b[38;5;28m",
	"\x1b[38;5;82m",
	"\x1b[38;5;120m",
}

// Gradient noise gives each depth layer a smooth independent drift with zero dependencies.
func noise(x, y float64) float64 {
	ix := int32(math.Floor(x))
	iy := int32(math.Floor(y))
	fx := x - float64(ix)
	fy := y - float64(iy)
	fade := func(t float64) float64 { return t * t * t * (t*(t*6-15) + 10) }
	gradient := func(gx, gy int32, dx, dy float64) float64 {
		h := uint32(gx*374761393) ^ uint32(gy*668265263)
		angle := float64((h^(h>>13))&255) * (math.Pi / 128.0)
		return math.Cos(angle)*dx + math.Sin(angle)*dy
	}
	a := gradient(ix, iy, fx, fy)
	b := gradient(ix+1, iy, fx-1, fy)
	c := gradient(ix, iy+1, fx, fy-1)
	d := gradient(ix+1, iy+1, fx-1, fy-1)
	u := fade(fx)
	v := fade(fy)
	return (a+(b-a)*u)*(1-v) + (c+(d-c)*u)*v
}

// ColliderFrame renders one animated Matrix collider frame sized to leave room for live status.
func ColliderFrame(seconds float64, columns, rows int, color bool, badge string) []string {
	width := min(100, columns-1)
	height := min(27, rows-5)
	if width < 60 || height < 15 {
		return nil
	}
	grid := make([][]rune, height)
	bands := make([][]int, height)
	for y := range height {
		grid[y] = make([]rune, width)
		bands[y] = make([]int, width)
		for x := range width {
			grid[y][x] = ' '
		}
	}
	put := func(xf, yf float64, c rune, band int) {
		x := int(math.Round(xf))
		y := int(math.Round(yf))
		if x < 0 || x >= width || y < 0 || y >= height {
			return
		}
		grid[y][x] = c
		bands[y][x] = band
	}

	depthGlyphs := []rune(".:01|")
	for y := 0; y < height-2; y++ {
		for x := 1; x < width-1; x++ {
			depth := noise(float64(x)*0.065+seconds*0.025, float64(y)*0.13-seconds*0.018) +
				0.5*noise(float64(x)*0.15-seconds*0.016, float64(y)*0.22+seconds*0.023) +
				0.22*noise(float64(x)*0.31+seconds*0.009, float64(y)*0.32+seconds*0.011)
			if depth > 0.15 {
				idx := min(4, int(math.Floor((depth-0.15)*9)))
				if idx >= 0 {
					put(float64(x), float64(y), depthGlyphs[idx], 1)
				}
			}
		}
	}

	cy := float64(height-4) / 2.0
	for layer := 0; layer < 2; layer++ {
		speed := 0.23
		if layer == 1 {
			speed = -0.17
		}
		for j := 0; j < 240; j++ {
			angle := float64(j) * math.Pi / 120.0
			pulse := math.Mod(math.Mod(angle-seconds*speed, 2*math.Pi)+2*math.Pi, 2*math.Pi)
			ch := '.'
			band := 2
			if pulse < 0.12 {
				ch = 'o'
				band = 3
			}
			put(
				float64(width-1)/2.0+(float64(width)/2.0-2-float64(layer*2))*math.Cos(angle),
				cy+(cy-float64(layer))*math.Sin(angle),
				ch,
				band,
			)
		}
	}

	streamGlyphs := []rune("01:")
	streamSpan := float64(height - 3)
	for x := 10; x < width-10; x += 5 {
		head := math.Mod(seconds*(0.7+float64(x%7)*0.13)+float64(x*3), streamSpan)
		for trail := 0; trail < 4; trail++ {
			y := int(math.Floor(math.Mod(head-float64(trail)+streamSpan, streamSpan)))
			ch := streamGlyphs[(x+trail+int(math.Floor(seconds*3)))%3]
			put(float64(x), float64(y), ch, 3-min(2, trail))
		}
	}

	letters := compactWordmark
	if width >= 90 {
		letters = wordmark
	}
	wordWidth := 0
	for _, line := range letters {
		if len(line) > wordWidth {
			wordWidth = len(line)
		}
	}
	left := (width - wordWidth) / 2
	top := max(3, int(math.Floor(cy-float64(len(letters))/2.0)))
	for y, row := range letters {
		for x, c := range row {
			if c == ' ' {
				continue
			}
			drift := noise(float64(x)*0.21+seconds*0.035, float64(y)*0.37-seconds*0.047)
			shimmer := noise(float64(x)*0.53-seconds*0.023+19, float64(y)*0.61+seconds*0.031)
			highlight := drift + 0.35*shimmer
			glyph := '■'
			if highlight < -0.18 {
				glyph = '▪'
			}
			band := 3
			if highlight > 0.22 {
				band = 4
			}
			put(float64(left+x), float64(top+y), glyph, band)
		}
	}

	if badge != "" {
		badgeRow := top + len(letters) + 1
		if badgeRow < height-1 {
			badgeLeft := (width - len(badge)) / 2
			for x, c := range badge {
				put(float64(badgeLeft+x), float64(badgeRow), c, 4)
			}
		}
	}

	footer := "YOUR MACHINE. YOUR AGENTS. YOUR COMMAND."
	footerLeft := (width - len(footer)) / 2
	for x, c := range footer {
		put(float64(footerLeft+x), float64(height-1), c, 3)
	}

	lines := make([]string, height)
	for y := range height {
		if !color {
			lines[y] = string(grid[y])
			continue
		}
		var sb strings.Builder
		band := -1
		for x, c := range grid[y] {
			if bands[y][x] != band {
				band = bands[y][x]
				sb.WriteString(ansiBands[band])
			}
			sb.WriteRune(c)
		}
		sb.WriteString("\x1b[0m")
		lines[y] = sb.String()
	}
	return lines
}

// IsTTY reports whether f is attached to an interactive terminal.
func IsTTY(f *os.File) bool {
	if f == nil {
		return false
	}
	st, err := f.Stat()
	if err != nil {
		return false
	}
	return st.Mode()&os.ModeCharDevice != 0
}

// UseColor reports whether ANSI colors should be emitted for stdout.
func UseColor() bool {
	if os.Getenv("NO_COLOR") != "" || os.Getenv("TERM") == "dumb" {
		return false
	}
	return IsTTY(os.Stdout)
}

// TerminalSize returns (columns, rows) with sensible defaults when non-interactive.
func TerminalSize() (int, int) {
	cols, rows := 96, 28
	if c, err := strconv.Atoi(os.Getenv("COLUMNS")); err == nil && c > 0 {
		cols = c
	}
	if r, err := strconv.Atoi(os.Getenv("LINES")); err == nil && r > 0 {
		rows = r
	}
	if IsTTY(os.Stdout) {
		cmd := exec.Command("stty", "size")
		cmd.Stdin = os.Stdin
		if out, err := cmd.Output(); err == nil {
			fields := strings.Fields(string(out))
			if len(fields) == 2 {
				if r, err := strconv.Atoi(fields[0]); err == nil && r > 0 {
					rows = r
				}
				if c, err := strconv.Atoi(fields[1]); err == nil && c > 0 {
					cols = c
				}
			}
		}
	}
	return cols, rows
}

// Color helpers matching the Vorteo CLI installer palette.
func Green(s string, color bool) string {
	if !color {
		return s
	}
	return fmt.Sprintf("\x1b[38;5;82m%s\x1b[0m", s)
}

func Bright(s string, color bool) string {
	if !color {
		return s
	}
	return fmt.Sprintf("\x1b[1;38;5;120m%s\x1b[0m", s)
}

func Dim(s string, color bool) string {
	if !color {
		return s
	}
	return fmt.Sprintf("\x1b[38;5;245m%s\x1b[0m", s)
}

func Amber(s string, color bool) string {
	if !color {
		return s
	}
	return fmt.Sprintf("\x1b[38;5;214m%s\x1b[0m", s)
}

func Red(s string, color bool) string {
	if !color {
		return s
	}
	return fmt.Sprintf("\x1b[38;5;196m%s\x1b[0m", s)
}
