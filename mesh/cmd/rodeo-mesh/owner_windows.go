//go:build windows

package main

import "os"

func isOwnedPrivateDir(stat os.FileInfo) bool {
	return stat.IsDir()
}
