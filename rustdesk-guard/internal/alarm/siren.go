// Package alarm plays the warning siren.
package alarm

import (
	"bytes"
	"encoding/binary"
	"math"
)

const sampleRate = 22050

// siren returns one second of a two-tone beep as a WAV file that loops cleanly.
func siren() []byte {
	const beep, gap = 0.2, 0.05
	samples := make([]int16, sampleRate)
	for i := range samples {
		t := float64(i) / sampleRate
		slot := int(t / (beep + gap))
		into := t - float64(slot)*(beep+gap)
		if into >= beep {
			continue
		}
		freq := 880.0
		if slot%2 == 1 {
			freq = 1320
		}
		// Short ramps avoid clicks; the third harmonic cuts through small speakers.
		env := min(1, into/0.005, (beep-into)/0.005)
		w := 2 * math.Pi * freq * into
		samples[i] = int16(env * 26000 * (0.8*math.Sin(w) + 0.2*math.Sin(3*w)))
	}
	size := uint32(len(samples) * 2)
	var b bytes.Buffer
	b.WriteString("RIFF")
	binary.Write(&b, binary.LittleEndian, 36+size)
	b.WriteString("WAVEfmt ")
	binary.Write(&b, binary.LittleEndian, struct {
		Size             uint32
		Format, Channels uint16
		Rate, ByteRate   uint32
		Align, Bits      uint16
	}{16, 1, 1, sampleRate, sampleRate * 2, 2, 16})
	b.WriteString("data")
	binary.Write(&b, binary.LittleEndian, size)
	binary.Write(&b, binary.LittleEndian, samples)
	return b.Bytes()
}
