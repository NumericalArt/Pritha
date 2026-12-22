"""Root-owned entrypoint in the dedicated Lima guest. Inputs are controls, never chat text."""
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import stat
import subprocess
import sys
import tarfile
import tempfile

BASE = Path("/var/lib/pritha-google")
PROGRAMS = Path("/usr/local/lib/pritha-google")
AGY = Path("/usr/local/bin/agy")
UID = 19620
AGENT_NAME = "agent"
AGENT_HOME = Path("/home") / AGENT_NAME
ARCHIVE = PROGRAMS / "release.tgz"
DIGEST = "5c5bdf9015fb5df32726e4e79d87ff19739288135281958f8c79291e2b14421283a454c3933600cc11dc0e4bc905bc62103d09df5b53046604afea968a35d05d"
RULES = {"permissions": {"allow": ["mcp(pritha/*)"], "deny": ["read_file(*)", "write_file(*)", "command(*)", "read_url(*)", "execute_url(*)", "unsandboxed(*)"]}}

def provision():
    try:
        user = pwd.getpwuid(UID)
    except KeyError:
        subprocess.run(["/usr/sbin/useradd","--system","--uid",str(UID),"--user-group","--no-create-home",
                        "--home-dir",str(AGENT_HOME),"--shell","/usr/sbin/nologin","pritha-agy"],check=True)
        user = pwd.getpwuid(UID)
    if user.pw_name != "pritha-agy" or user.pw_gid == 0:
        raise ValueError("guest identity")
    with ARCHIVE.open("rb") as stream:
        if hashlib.file_digest(stream, "sha512").hexdigest() != DIGEST:
            raise ValueError("archive")
    with tarfile.open(ARCHIVE,"r:gz") as archive:
        members = archive.getmembers()
        if len(members) != 1 or members[0].name != "antigravity" or not members[0].isfile():
            raise ValueError("archive members")
        with tempfile.NamedTemporaryFile(dir=AGY.parent, delete=False) as out:
            source = archive.extractfile(members[0])
            while block := source.read(1024 * 1024):
                out.write(block)
            os.fchmod(out.fileno(),0o555)
        os.replace(out.name,AGY)
    ARCHIVE.unlink()
    BASE.mkdir(mode=0o700,exist_ok=True)
    (BASE / "homes").mkdir(mode=0o700,exist_ok=True)
    settings = PROGRAMS / "settings.json"
    settings.write_text(json.dumps(RULES))
    settings.chmod(0o444)

def native_home(mode, segment):
    homes = BASE / "homes"
    enrollment = homes / "enroll"
    previous = BASE / "last-segment"
    if mode == "acp":
        if not re.fullmatch(r"[a-f0-9]{64}",segment):
            raise ValueError("segment")
        target = homes / segment
        if not target.exists() and enrollment.exists():
            os.rename(enrollment,target)
        previous.write_text(segment)
    elif mode in ("status","catalogue") and not enrollment.exists() and previous.exists():
        saved = previous.read_text()
        if not re.fullmatch(r"[a-f0-9]{64}",saved):
            raise ValueError("saved segment")
        target = homes / saved
    elif mode == "verify":
        target = homes / "verify"
    else:
        target = enrollment
    target.mkdir(mode=0o700,exist_ok=True)
    os.chown(target,UID,pwd.getpwuid(UID).pw_gid)
    return target

def execute(mode,segment,nonce,proxy,mcp,expected):
    if mode not in ("login","status","catalogue","acp","verify") or not re.fullmatch(r"[a-f0-9]{32}",nonce):
        raise ValueError("operation")
    if mode == "acp" and not re.fullmatch(r"[a-f0-9]{64}",expected):
        raise ValueError("account")
    if not (1 <= proxy <= 65535 and 0 <= mcp <= 65535 and mcp != proxy):
        raise ValueError("ports")
    home = native_home(mode,segment)
    gid = pwd.getpwuid(UID).pw_gid
    with tempfile.TemporaryDirectory(prefix="pritha-google-",dir="/run") as temp:
        root = Path(temp)
        root.chmod(0o755)
        for directory in ("usr","etc","etc/ssl","proc","sys","dev","run","tmp","workspace","home",AGENT_HOME.relative_to("/"),"var","var/tmp"):
            (root/directory).mkdir(exist_ok=True)
        for name in ("bin","sbin","lib"):
            (root/name).symlink_to("usr/"+name)
        (root/"etc/hosts").write_text("127.0.0.1 localhost\n::1 localhost\n")
        (root/"etc/passwd").write_text(f"root:x:0:0:root:/root:/bin/false\n{AGENT_NAME}:x:{UID}:{gid}:Agent:{AGENT_HOME}:/bin/false\n")
        (root/"etc/group").write_text(f"root:x:0:\nagent:x:{gid}:\n")
        (root/"etc/nsswitch.conf").write_text("passwd: files\ngroup: files\nhosts: files\n")
        for d in ("tmp","var/tmp"):
            (root/d).chmod(0o1777)
        # The guest mounts the host-authored policy over this file read-only.
        settings = home / ".gemini" / "antigravity-cli" / "settings.json"
        for d in (settings.parent.parent, settings.parent):
            if d.is_symlink(): raise ValueError("settings directory")
            d.mkdir(mode=0o700,exist_ok=True)
            os.chown(d,UID,gid)
        if settings.is_symlink(): raise ValueError("settings file")
        if not settings.exists(): settings.touch(mode=0o400)
        if not settings.is_file() or settings.stat().st_nlink != 1: raise ValueError("settings file")
        props = [
            "RootDirectory="+temp,"User="+str(UID),"Group="+str(gid),"WorkingDirectory=/workspace","MountAPIVFS=yes",
            "PrivateNetwork=yes","PrivateDevices=yes","PrivateIPC=yes","NoNewPrivileges=yes","CapabilityBoundingSet=",
            "ProtectSystem=strict","ProtectProc=invisible","ProtectKernelTunables=yes","ProtectKernelModules=yes",
            "ProtectControlGroups=yes","RestrictSUIDSGID=yes","RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK",
            "BindReadOnlyPaths=/usr:/usr","BindReadOnlyPaths=/etc/ssl:/etc/ssl",
            f"BindPaths={home}:{AGENT_HOME}",f"ReadWritePaths={AGENT_HOME}",
            "BindReadOnlyPaths="+str(PROGRAMS/"settings.json")+f":{AGENT_HOME}/.gemini/antigravity-cli/settings.json",
            "TemporaryFileSystem=/tmp:rw,nosuid,nodev,size=1G","TemporaryFileSystem=/var/tmp:rw,nosuid,nodev,size=64M",
            "RuntimeMaxSec="+("900" if mode == "login" else "3600"),"MemoryMax=3G","TasksMax=256","KillMode=control-group",
        ]
        for label,port in (("proxy",proxy),("mcp",mcp)):
            if not port: continue
            sock=Path("/tmp/pritha-google-"+nonce+"-"+label)
            info=sock.lstat()
            if not stat.S_ISSOCK(info.st_mode) or info.st_uid != 1000:
                raise ValueError("forwarding socket")
            os.chown(sock,UID,gid)
            props.append("BindReadOnlyPaths="+str(sock)+":/run/"+label+".sock")
        cmd=["/usr/bin/systemd-run","--quiet","--collect","--wait","--pty" if mode=="login" and sys.stdin.isatty() else "--pipe"]
        for prop in props: cmd.extend(("--property",prop))
        cmd+=["/usr/bin/env","-i",f"HOME={AGENT_HOME}",f"USER={AGENT_NAME}","PATH=/usr/local/bin:/usr/bin:/bin","LANG=C.UTF-8","TERM=xterm-256color",
              "/usr/bin/python3","-I",str(PROGRAMS/"bridge.py"),mode,str(proxy),str(mcp),expected]
        return subprocess.run(cmd,check=False).returncode

if __name__ == "__main__":
    try:
        if sys.argv[1:] == ["provision"]:
            provision()
        else:
            mode,segment,nonce,proxy,mcp,expected=sys.argv[1:]
            sys.exit(execute(mode,segment,nonce,int(proxy),int(mcp),expected))
    except (OSError,ValueError,subprocess.SubprocessError,tarfile.TarError):
        print("google_linux_worker_failed",file=sys.stderr)
        sys.exit(70)
