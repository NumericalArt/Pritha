"""Unprivileged guest process. Each fixed loopback port forwards to one host capability."""
import asyncio
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import socket
import sys

def verify_forwards(proxy,mcp):
    p=http.client.HTTPConnection("127.0.0.1",int(proxy),timeout=4)
    try:
        p.request("CONNECT","not-allowed.invalid:443",headers={"Host":"not-allowed.invalid:443"})
        if p.getresponse().status!=403: raise ValueError("egress allowlist")
    finally: p.close()
    payload=json.loads(sys.stdin.buffer.readline(2048))
    conn=http.client.HTTPConnection("127.0.0.1",int(mcp),timeout=4)
    try:
        url="/mcp"
        request=json.dumps({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"verify_channel","arguments":{}}})
        conn.request("POST",url,body=request,headers={"Content-Type":"application/json","Authorization":"Bearer "+payload["token"]})
        response=conn.getresponse()
        if response.status!=200 or json.loads(response.read(4096))["result"]["content"][0]["text"]!=payload["challenge"]:
            raise ValueError("MCP reply")
    finally: conn.close()

async def run():
    mode,proxy,mcp,expected=sys.argv[1:]
    home = Path.home()
    if (os.getuid() == 0 or home.parent != Path("/home") or set(home.parent.iterdir()) != {home}
            or Path("/run/systemd/private").exists()):
        raise ValueError("isolation")
    routes=Path("/proc/net/route").read_text().splitlines()[1:]
    if any(row.split()[0] != "lo" for row in routes):
        raise ValueError("network")
    if not Path("/proc/self/status").read_text().split("NoNewPrivs:")[1].lstrip().startswith("1"):
        raise ValueError("privileges")
    async def pump(reader,writer):
        try:
            while data:=await reader.read(32768):
                writer.write(data)
                await writer.drain()
            if writer.can_write_eof(): writer.write_eof()
        except (BrokenPipeError,ConnectionError): pass
    async def forward(reader,writer,filename):
        try:
            outgoing,destination=await asyncio.open_unix_connection(filename)
            try: await asyncio.gather(pump(reader,destination),pump(outgoing,writer))
            finally: destination.close()
        finally: writer.close()
    servers=[]
    for label,number in (("proxy",int(proxy)),("mcp",int(mcp))):
        if number:
            filename="/run/"+label+".sock"
            servers.append(await asyncio.start_server(lambda r,w,f=filename:forward(r,w,f),"127.0.0.1",number,limit=65536))
    env={**os.environ,"HTTP_PROXY":"http://127.0.0.1:"+proxy,"HTTPS_PROXY":"http://127.0.0.1:"+proxy,
         "NO_PROXY":"localhost,127.0.0.1,::1","GODEBUG":"netdns=go","NO_COLOR":"1"}
    env.update({k.lower():env[k] for k in ("HTTP_PROXY","HTTPS_PROXY","NO_PROXY")})
    binary="/usr/local/bin/agy"
    async def account():
        cli=await asyncio.create_subprocess_exec(binary,"login","--status",env=env,stdout=asyncio.subprocess.PIPE,stderr=asyncio.subprocess.STDOUT)
        output,_=await asyncio.wait_for(cli.communicate(),12)
        value=output[:16384].decode("utf-8","replace")
        if cli.returncode==1 and "not signed in" in value.lower(): return {"signedIn":False,"identity":None}
        if cli.returncode!=0: raise ValueError("account")
        pattern=r"^\s*(?:signed in as|logged in as|account:)\s+([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})\s*$"
        matches={item.lower() for item in re.findall(pattern,value,re.M|re.I)}
        identity=hashlib.sha256(("google-antigravity\0"+matches.pop()).encode()).hexdigest() if len(matches)==1 else None
        return {"signedIn":True,"identity":identity}
    try:
        if mode=="verify":
            with socket.socket() as listener:
                listener.bind(("127.0.0.1",0))
                listener.listen(1)
                with socket.create_connection(listener.getsockname(),timeout=1):
                    peer,_=listener.accept()
                    peer.close()
            cli=await asyncio.create_subprocess_exec(binary,"--version",env=env,stdout=asyncio.subprocess.PIPE,stderr=asyncio.subprocess.STDOUT)
            reported,_=await cli.communicate()
            if cli.returncode or b"1.6.2" not in reported: raise ValueError("version")
            await asyncio.to_thread(verify_forwards,proxy,mcp)
            print(json.dumps({"linux":True,"nonRoot":True,"privateLoopback":True,"externalRoute":False,"workspaceEmpty":not any(Path("/workspace").iterdir()),
                              "hostMcp":True,"egressAllowlist":True,"version":"1.6.2"}))
            return 0
        if mode=="status":
            print(json.dumps(await account()))
            return 0
        if mode=="login":
            args=["login","--no-browser"]
        else:
            if expected!="diagnostic" and (await account())["identity"]!=expected: return 77
            args=["acp","--process-per-session","--sandbox","--disable-telemetry","--include-default-customizations=false"]
        cli=await asyncio.create_subprocess_exec(binary,*args,env=env)
        return await cli.wait()
    finally:
        for server in servers: server.close()
        for server in servers: await server.wait_closed()

if __name__=="__main__":
    try: sys.exit(asyncio.run(run()))
    except (OSError,ValueError,asyncio.TimeoutError):
        print("google_linux_isolation_unavailable",file=sys.stderr)
        sys.exit(71)
