package rustdesk

import "golang.org/x/sys/windows"

// Probe reports whether RustDesk is on and whether a session is open.
func Probe() (on, session bool) {
	return judge(list())
}

func list() (pipes []pipe) {
	pattern, _ := windows.UTF16PtrFromString(`\\.\pipe\*`)
	var data windows.Win32finddata
	h, err := windows.FindFirstFile(pattern, &data)
	if err != nil {
		return nil
	}
	defer windows.FindClose(h)
	for {
		// For pipes, the file size field holds the number of instances.
		pipes = append(pipes, pipe{windows.UTF16ToString(data.FileName[:]), data.FileSizeLow})
		if windows.FindNextFile(h, &data) != nil {
			return pipes
		}
	}
}
