import ctypes
import os
import sys

AT_FDCWD = -100
RENAME_NOREPLACE = 1
RENAME_EXCHANGE = 2


def publish_extension(source, target, operation):
    flags = {"install": RENAME_NOREPLACE, "upgrade": RENAME_EXCHANGE}[operation]
    renameat2 = getattr(ctypes.CDLL(None, use_errno=True), "renameat2", None)
    if renameat2 is None:
        raise SystemExit("This system does not support atomic extension installation (renameat2).")

    if renameat2(AT_FDCWD, os.fsencode(source), AT_FDCWD, os.fsencode(target), flags):
        raise SystemExit("Unable to install the extension atomically: " + os.strerror(ctypes.get_errno()))


if __name__ == "__main__":
    publish_extension(*sys.argv[1:])
