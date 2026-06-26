//go:build windows

package main

import "os/exec"

func openFile(path string) error {
	return exec.Command("cmd", "/c", "start", "", path).Start()
}
