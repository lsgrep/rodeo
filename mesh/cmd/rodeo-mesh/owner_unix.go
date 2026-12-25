//go:build unix

package main

import (
	"os"
	"syscall"
)

func isOwnedPrivateDir(stat os.FileInfo) bool {
	if !stat.IsDir() || stat.Mode().Perm()&0077 != 0 {
		return false
	}
	sys, ok := stat.Sys().(*syscall.Stat_t)
	return ok && int(sys.Uid) == os.Getuid()
}
