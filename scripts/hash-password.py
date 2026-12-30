import base64
import getpass
import hashlib
import secrets
import sys


ITERATIONS = 310_000
MIN_LENGTH = 10


def main():
    password = getpass.getpass("Enter a new app password (10+ characters): ")
    confirmation = getpass.getpass("Confirm the new app password: ")
    if password != confirmation:
        print("Passwords do not match.", file=sys.stderr)
        return 1
    if len(password) < MIN_LENGTH:
        print("Use at least 10 characters.", file=sys.stderr)
        return 1

    salt = secrets.token_bytes(16)
    derived = hashlib.pbkdf2_hmac(
        "sha256", password.encode("utf-8"), salt, ITERATIONS, dklen=32
    )
    encode = lambda value: base64.urlsafe_b64encode(value).decode("ascii").rstrip("=")
    print(f"pbkdf2_sha256${ITERATIONS}${encode(salt)}${encode(derived)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
