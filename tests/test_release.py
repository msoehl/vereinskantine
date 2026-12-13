"""Der Updater installiert nur Pakete mit gültiger Signatur, passender und neuerer Version."""
import io
import os
import shutil
import subprocess
import sys
import tarfile
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parent.parent / "raspi" / "verify-release.sh"
# Unter Windows die Git Bash neben git nehmen, nicht das bash.exe von WSL
BASH = shutil.which("bash")
if sys.platform == "win32":
    git = Path(shutil.which("git") or "git")
    BASH = next((str(d / "bin" / "bash.exe") for d in git.parents if (d / "bin" / "bash.exe").exists()), None)

pytestmark = pytest.mark.skipif(not (BASH and shutil.which("ssh-keygen")),
                                reason="bash und ssh-keygen nötig")


@pytest.fixture
def release(tmp_path):
    for name in ("key", "other"):
        subprocess.run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", str(tmp_path / name)], check=True)
    kind, key = (tmp_path / "key.pub").read_text().split()[:2]
    (tmp_path / "signers").write_bytes(f'release namespaces="vereinskantine-release" {kind} {key}\n'.encode())

    def build(version="v1.2.0", signed_with="key"):
        data = f"{version}\n".encode()
        with tarfile.open(tmp_path / "pkg.tar.gz", "w:gz") as tar:
            info = tarfile.TarInfo("vereinskantine/VERSION")
            info.size = len(data)
            tar.addfile(info, io.BytesIO(data))
        (tmp_path / "pkg.tar.gz.sig").unlink(missing_ok=True)
        subprocess.run(["ssh-keygen", "-Y", "sign", "-q", "-f", str(tmp_path / signed_with),
                        "-n", "vereinskantine-release", str(tmp_path / "pkg.tar.gz")], check=True)

    def verify(tag="v1.2.0", installed="v1.1.0"):
        return subprocess.run([BASH, SCRIPT.as_posix(), "pkg.tar.gz", "pkg.tar.gz.sig", tag, installed],
                              cwd=tmp_path, env={**os.environ, "RELEASE_SIGNERS": "signers"},
                              capture_output=True).returncode

    return tmp_path, build, verify


def test_gueltiges_paket(release):
    _, build, verify = release
    build()
    assert verify() == 0


def test_fremder_schluessel(release):
    _, build, verify = release
    build(signed_with="other")
    assert verify() != 0


def test_veraendertes_paket(release):
    path, build, verify = release
    build()
    with open(path / "pkg.tar.gz", "ab") as f:
        f.write(b"x")
    assert verify() != 0


def test_altes_paket_unter_neuem_tag(release):
    _, build, verify = release
    build("v1.0.0")
    assert verify(tag="v1.3.0") != 0


def test_rueckschritt(release):
    _, build, verify = release
    build("v1.0.0")
    assert verify(tag="v1.0.0", installed="v1.1.0") != 0
