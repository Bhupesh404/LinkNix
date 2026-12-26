#!/usr/bin/env python3
"""Local Brave native host; only the user-installed portal and wired adapter are allowed."""
import http.client
import ipaddress
import json
import os
import re
import socket
import ssl
import struct
import subprocess
import sys
import time
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urlencode, urljoin, urlsplit

HERE = Path(__file__).resolve().parent
CONFIG = HERE / "settings.json"
# Darwin IP_BOUND_IF; Windows IP_UNICAST_IF is used independently below.
IP_BOUND_IF = 25
PRIVATE_NETS = tuple(map(ipaddress.ip_network, ('10.0.0.0/8','172.16.0.0/12','192.168.0.0/16')))
MAX_BODY = 128 * 1024
CANARY = "http://detectportal.brave-http-only.com/"
MAC = re.compile(r'(?i)\b(?:[0-9a-f]{1,2}:){5}[0-9a-f]{1,2}\b')
CHALLENGE = re.compile(r'recaptcha|hcaptcha|turnstile|captcha|auth_pass2|auth_user2|one-time-code|\botp\b|\btotp\b|\bmfa\b|one[- ]time (?:code|password)|two[- ]factor|multi[- ]factor', re.I)
REJECTED = re.compile(r'authentication failed|login failed|invalid (?:credentials|password|username|login)|wrong password|incorrect (?:password|username|credentials)', re.I)


def portal(url):
    p = urlsplit(url)
    if len(url) > 4096 or any(ord(c) <= 32 or ord(c) > 126 for c in url):
        raise ValueError("invalid portal URL")
    if p.scheme not in ('http', 'https') or p.username is not None or p.password is not None or p.fragment or not p.hostname:
        raise ValueError("invalid portal URL")
    ip = ipaddress.IPv4Address(p.hostname)
    if not any(ip in net for net in PRIVATE_NETS):
        raise ValueError("only a private IPv4 portal is supported")
    return p


def origin(p):
    return p.scheme, p.hostname, p.port or (443 if p.scheme == 'https' else 80)


def run(args):
    return subprocess.run(args, text=True, capture_output=True, timeout=1.5, check=False).stdout


def windows_query(script, *, runner=subprocess.run):
    """Run only fixed, local Windows networking queries. Never pass secrets."""
    ps = Path(os.environ.get('SystemRoot', r'C:\Windows')) / 'System32' / 'WindowsPowerShell' / 'v1.0' / 'powershell.exe'
    prefix = "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; [Console]::OutputEncoding=[Text.Encoding]::UTF8; "
    process = runner([str(ps), '-NoLogo', '-NoProfile', '-NonInteractive', '-Command', prefix + script],
                     capture_output=True, encoding='utf-8-sig', timeout=5, check=True,
                     creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    return json.loads(process.stdout)


def windows_index(interface):
    if not isinstance(interface, str) or not re.fullmatch(r'[1-9][0-9]{0,7}', interface):
        raise ValueError('invalid Windows adapter index')
    index = int(interface)
    if index >= (1 << 24):
        raise ValueError('unsupported Windows adapter index')
    return index


def windows_mac(value):
    if not isinstance(value, str) or not re.fullmatch(r'[0-9a-fA-F]{2}(?:[-:][0-9a-fA-F]{2}){5}', value):
        return None
    normalized = value.lower().replace('-', ':')
    return None if normalized in ('00:00:00:00:00:00','ff:ff:ff:ff:ff:ff') else normalized


def windows_adapters(*, query=windows_query):
    data = query("$items=@(Get-NetAdapter -Physical | Where-Object { $_.Status -eq 'Up' -and [int]$_.InterfaceType -eq 6 } | Select-Object Name,ifIndex,MacAddress); ConvertTo-Json -InputObject $items -Compress")
    return data if isinstance(data,list) else []


def windows_adapter(interface, *, query=windows_query):
    index = windows_index(interface)
    data = query(
        f"$i={index}; "
        "$a=Get-NetAdapter -Physical | Where-Object { $_.ifIndex -eq $i -and $_.Status -eq 'Up' -and [int]$_.InterfaceType -eq 6 }; "
        "$ip=@(Get-NetIPAddress -AddressFamily IPv4 -InterfaceIndex $i -ErrorAction SilentlyContinue | "
        "Where-Object { $_.AddressState -eq 'Preferred' -and -not $_.SkipAsSource } | Select-Object -ExpandProperty IPAddress); "
        "ConvertTo-Json -InputObject @{ mac=$a.MacAddress; ip=$ip } -Compress"
    )
    mac = windows_mac(data.get('mac'))
    addresses = data.get('ip')
    if not mac or not isinstance(addresses,list):
        return None
    addresses = [ipaddress.IPv4Address(a) for a in addresses]
    valid = [str(a) for a in addresses if not (a.is_link_local or a.is_loopback or a.is_unspecified or a.is_multicast)]
    # A multihomed same-adapter setup needs an explicit source choice, rather than a guess.
    return (valid[0], mac) if len(valid) == 1 else None


def windows_neighbor(interface, target, *, query=windows_query):
    index, ip = windows_index(interface), str(ipaddress.IPv4Address(target))
    data = query(
        f"$i={index}; $target='{ip}'; "
        "$r=@(Find-NetRoute -InterfaceIndex $i -RemoteIPAddress $target | Where-Object { $_.DestinationPrefix -and $_.InterfaceIndex -eq $i }); "
        "if($r.Count -ne 1){'{}';exit}; "
        "$hop=if($r[0].NextHop -eq '0.0.0.0'){$target}else{[string]$r[0].NextHop}; "
        "$n=@(Get-NetNeighbor -InterfaceIndex $i -AddressFamily IPv4 -IPAddress $hop -ErrorAction SilentlyContinue | "
        "Where-Object { $_.State -in @('Reachable','Stale','Delay','Probe','Permanent') }); "
        "if($n.Count -ne 1){'{}';exit}; "
        "ConvertTo-Json -InputObject @{ ip=$hop; mac=$n[0].LinkLayerAddress } -Compress"
    )
    mac = windows_mac(data.get('mac'))
    return (str(ipaddress.IPv4Address(data['ip'])), mac) if mac else None


def windows_default_route(*, query=windows_query):
    data = query(
        "$rows=@(); foreach ($dest in @('1.1.1.1','2606:4700:4700::1111')) { "
        "try { $r=Find-NetRoute -RemoteIPAddress $dest | Where-Object DestinationPrefix | Select-Object -First 1; "
        "if($r){ $a=Get-NetAdapter -IncludeHidden | Where-Object ifIndex -eq $r.InterfaceIndex | Select-Object -First 1; "
        "$kind=if($a){[int]$a.InterfaceType}else{0}; "
        "$rows+=@{kind=$kind;physical=[bool]$a.HardwareInterface} } } catch {} }; "
        "ConvertTo-Json -InputObject $rows -Compress"
    )
    if not isinstance(data,list) or not data:
        return 'unknown'
    values = {('wifi' if row.get('kind') == 71 else 'ethernet' if row.get('kind') == 6 and row.get('physical') is True
               else 'tunnel' if row.get('kind') in (23,131) else 'unknown') for row in data}
    return next(iter(values)) if len(values) == 1 else 'mixed'


def default_route_media(*, command=run):
    """Classify both macOS default routes without sending traffic or revealing addresses."""
    if sys.platform == 'win32':
        return windows_default_route()
    routes = []
    for family in ('-inet', '-inet6'):
        try:
            result = command(['/sbin/route', '-n', 'get', family, 'default'])
        except (OSError, subprocess.SubprocessError):
            continue
        match = re.search(r'^\s*interface:\s*(\w+)\s*$', result, re.M)
        if match:
            routes.append(match.group(1))
    if not routes:
        return 'unknown'
    try:
        ports = command(['/usr/sbin/networksetup', '-listallhardwareports'])
    except (OSError, subprocess.SubprocessError):
        ports = ''
    mapped = {}
    for match in re.finditer(r'^Hardware Port:\s*([^\r\n]+)\r?\nDevice:\s*(\w+)', ports, re.M):
        name, device = match.groups()
        key = name.casefold()
        if 'wi-fi' in key or 'airport' in key:
            mapped[device] = 'wifi'
        elif re.search(r'ethernet|(?:\b|/)lan\b|thunderbolt bridge', key):
            mapped[device] = 'ethernet'
    labels = {mapped.get(dev, 'tunnel' if re.match(r'^(utun|tun|tap|ppp|ipsec)\d+$', dev) else 'unknown') for dev in routes}
    return next(iter(labels)) if len(labels) == 1 else 'mixed'


def norm_mac(value):
    return ':'.join(chunk.lower().zfill(2) for chunk in value.split(':'))


def wired_candidate(interface):
    hardware = run(['/usr/sbin/networksetup','-listallhardwareports'])
    for port in re.split(r'\n\s*\n', hardware):
        match = re.search(r'^Device:\s+(en\d+)\s*$', port, re.M)
        label = re.search(r'^Hardware Port:\s+(.+?)\s*$', port, re.M)
        if match and label and match[1] == interface:
            return bool(re.search(r'ethernet|\blan\b|10/100|gigabit', label[1], re.I))
    return False


def adapter(interface):
    if sys.platform == 'win32':
        return windows_adapter(interface)
    if sys.platform != 'darwin' or not re.fullmatch(r'en\d{1,3}', interface):
        return None
    status = run(['/sbin/ifconfig', interface])
    active = re.search(r'^\s*status:\s+active\s*$', status, re.M)
    ip = re.search(r'^\s*inet\s+(\d+(?:\.\d+){3})\s', status, re.M)
    mac = re.search(r'^\s*ether\s+(' + MAC.pattern.replace('(?i)', '') + ')', status, re.M | re.I)
    if not active or not ip or not mac:
        return None
    addr = ipaddress.IPv4Address(ip[1])
    if addr.is_link_local or addr.is_unspecified:
        return None
    # Exclude Wi-Fi or an interface number re-used by a different device.
    media = re.search(r'^\s*media:\s+(.+?)\s*$', status, re.M)
    if not media or '802.11' in media[1] or not wired_candidate(interface):
        return None
    return str(addr), norm_mac(mac[1])


def neighbor(interface, target):
    if sys.platform == 'win32':
        return windows_neighbor(interface, target)
    scoped = run(['/sbin/route', '-n', 'get', '-ifscope', interface, target])
    out = dict(re.findall(r'^\s*(interface|gateway):\s+(\S+)', scoped, re.M))
    if out.get('interface') != interface:
        return None
    try:
        next_ip = str(ipaddress.IPv4Address(out.get('gateway', '')))
    except ValueError:
        next_ip = target
    neighbors = run(['/usr/sbin/arp', '-n', '-i', interface, next_ip])
    for line in neighbors.splitlines():
        if f'({next_ip})' in line and re.search(r'\bon ' + re.escape(interface) + r'\b', line):
            found = MAC.search(line)
            if found:
                return next_ip, norm_mac(found[0])
    return None


def bound_connect(interface, local_ip, addresses, port, timeout=2):
    if sys.platform == 'win32':
        idx = windows_index(interface)
    elif sys.platform == 'darwin':
        idx = socket.if_nametoindex(interface)
    else:
        raise RuntimeError('No supported interface-binding implementation')
    err = OSError('no bound route')
    # Limited to IPv4; all addresses remain bound to the same interface and source.
    deadline = time.monotonic() + timeout
    for ip in addresses[:3]:
        sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        try:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError('bound connect timed out')
            sock.settimeout(remaining)
            option = 31 if sys.platform == 'win32' else IP_BOUND_IF
            raw = struct.pack('!I', idx) if sys.platform == 'win32' else idx
            sock.setsockopt(socket.IPPROTO_IP, option, raw)
            if sock.getsockopt(socket.IPPROTO_IP, option) != idx:
                raise OSError('bound interface could not be confirmed')
            sock.bind((local_ip, 0))
            sock.connect((ip, port))
            if sock.getsockname()[0] != local_ip:
                raise OSError('unexpected source address')
            return sock
        except OSError as e:
            sock.close()
            err = e
    raise err


def request(interface, local_ip, url, payload=None, cookie=''):
    p = urlsplit(url)
    if p.scheme not in ('http', 'https') or p.hostname is None:
        raise ValueError("invalid request")
    port = p.port or (443 if p.scheme == 'https' else 80)
    try:
        addresses = [str(ipaddress.IPv4Address(p.hostname))]
    except ValueError:
        # DNS may be answered by macOS using another interface. No portal DNS is used:
        # only the two fixed public HTTPS probes can reach this branch.
        addresses = list(dict.fromkeys(item[4][0] for item in socket.getaddrinfo(
            p.hostname, port, socket.AF_INET, socket.SOCK_STREAM)))
    conn = http.client.HTTPConnection(p.hostname, port, timeout=2)
    sock = bound_connect(interface, local_ip, addresses, port)
    try:
        if p.scheme == 'https':
            sock = ssl.create_default_context().wrap_socket(sock, server_hostname=p.hostname)
        conn.sock = sock
        headers = {'Accept-Encoding': 'identity', 'Connection': 'close', 'User-Agent': 'Brave-LAN-Auto-Login/1.4'}
        if payload is not None:
            headers.update({'Content-Type': 'application/x-www-form-urlencoded',
                            'Origin': f'{p.scheme}://{p.netloc}'})
            if cookie:
                headers['Cookie'] = cookie
        conn.request('GET' if payload is None else 'POST', (p.path or '/') + ('?' + p.query if p.query else ''),
                     body=payload, headers=headers)
        resp = conn.getresponse()
        if resp.headers.get('Content-Encoding', 'identity').lower() != 'identity':
            raise OSError('unsupported response encoding')
        status, response_headers = resp.status, resp.headers
        # POST redirects are never followed. The next operation is a fresh HTTPS probe.
        body = b'' if payload is not None and 300 <= status < 400 else resp.read(MAX_BODY + 1)
        if len(body) > MAX_BODY:
            raise OSError('response too large')
        return status, response_headers, body
    finally:
        conn.close()
        sock.close()


class StaticForms(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.current = None
        self.forms = []
        self.unsafe = False

    def handle_starttag(self, tag, attrs):
        if len(set(k for k, _ in attrs)) != len(attrs):
            self.unsafe = True
        attrs = {k: v or '' for k, v in attrs}
        if tag in ('script', 'iframe', 'base', 'object', 'embed') or any(k.startswith('on') for k in attrs):
            self.unsafe = True
        if tag == 'form' and self.current is None:
            self.current = [attrs, []]
        elif tag == 'form':
            self.unsafe = True
        elif self.current is not None and tag in ('button', 'input', 'select', 'textarea'):
            self.current[1].append((tag, attrs))
        if 'form' in attrs:
            self.unsafe = True

    def handle_endtag(self, tag):
        if tag == 'form' and self.current is not None:
            self.forms.append(self.current)
            self.current = None


def form_spec(page, url):
    if CHALLENGE.search(page):
        return "manual"
    parser = StaticForms()
    parser.feed(page)
    parser.close()
    if parser.unsafe or parser.current is not None:
        return "manual"
    if len(parser.forms) != 1:
        return "manual" if parser.forms else "unknown"
    form, inputs = parser.forms[0]
    if form.get('method', '').lower() != 'post' or form.get('target','_self').lower() != '_self':
        return "manual"
    if form.get('enctype','application/x-www-form-urlencoded').lower() != 'application/x-www-form-urlencoded':
        return "manual"
    dest = urljoin(url, form.get('action', ''))
    try:
        if origin(portal(dest)) != origin(portal(url)):
            return "manual"
    except ValueError:
        return "manual"

    fields = []
    seen = set()
    submit = None
    user = pwd = 0
    for tag, attrs in inputs:
        if ('formaction' in attrs or 'formenctype' in attrs or 'formmethod' in attrs or 'formtarget' in attrs or
            'formnovalidate' in attrs or 'readonly' in attrs or 'pattern' in attrs or 'disabled' in attrs or 'hidden' in attrs):
            return "manual"
        field = attrs.get('name', '')
        kind = attrs.get('type', 'submit' if tag == 'button' else 'text').lower()
        if tag == 'input' and field == 'auth_user' and kind in ('text', 'email', 'tel'):
            user += 1
            fields.append((field, 'user', ''))
        elif tag == 'input' and field == 'auth_pass' and kind == 'password':
            pwd += 1
            fields.append((field, 'password', ''))
        elif kind == 'submit' and tag in ('input', 'button') and field in ('accept', '') and submit is None:
            submit = True
            if field:
                fields.append((field, 'literal', attrs.get('value', 'Submit Query' if tag == 'input' else '')))
        elif tag == 'input' and kind == 'hidden' and field:
            fields.append((field, 'literal', attrs.get('value', '')))
        else:
            return "manual"
        if field and field in seen:
            return "manual"
        seen.add(field)
    return (dest, fields) if (user, pwd, submit) == (1, 1, True) else "manual"


def cookie_for(headers, url, dest):
    # Support no-cookie portals only. A session cookie requirement is handled manually
    # rather than implementing a partial browser cookie policy.
    return "" if not headers.get_all('Set-Cookie') else None


def online(interface, src, fetch=request):
    for url, expected, status in (
        ('https://www.gstatic.com/generate_204', b'', 204),
        ('https://detectportal.firefox.com/success.txt', b'success', 200),
    ):
        try:
            code, _, body = fetch(interface, src, url)
            if code == status and body.strip() == expected:
                return True
        except (OSError, ValueError, http.client.HTTPException):
            pass
    return False


def captive_signal(code, interface, src, portal_url, fetch):
    if code == 511:
        return 'approved'
    try:
        result, headers, _ = fetch(interface, src, CANARY)
        if result == 511:
            return 'none'  # Only a 511 from the exact approved portal is explicit approval.
        if result not in (301, 302, 303, 307, 308):
            return 'none'
        redirect = headers.get('Location', '')
        if not redirect:
            return 'foreign'
        try:
            target = portal(urljoin(CANARY, redirect))
        except ValueError:
            return 'foreign'
        return 'approved' if origin(target) == origin(portal(portal_url)) else 'foreign'
    except (OSError, ValueError, http.client.HTTPException):
        return 'none'


def evaluate(config, message, *, wire=adapter, fetch=request, identify=neighbor):
    if message.get('url') != config['url'] or message.get('op') not in ('status', 'login'):
        return {'state':'unapproved'}
    operation = message['op']
    interface = config['interface']
    info = wire(interface)
    if info is None:
        return {'state':'disconnected'}
    src, hardware = info
    if hardware != config['adapter_mac']:
        return {'state':'unapproved'}
    if online(interface, src, fetch):
        return {'state':'online'}
    p = portal(config['url'])
    try:
        code, headers, packet = fetch(interface, src, config['url'])
    except (OSError, ValueError, http.client.HTTPException):
        return {'state':'unknown'}
    fingerprint = identify(interface, p.hostname)
    if not fingerprint or list(fingerprint) != config['neighbor']:
        return {'state':'unapproved'}
    if code not in (200, 511) or headers.get_content_type() not in ('text/html','application/xhtml+xml'):
        return {'state':'unknown'}
    try:
        page = packet.decode(headers.get_content_charset() or 'utf-8')
    except (LookupError, UnicodeError):
        return {'state':'manual'}
    if REJECTED.search(page):
        return {'state':'manual'}
    found = form_spec(page, config['url'])
    if not isinstance(found, tuple):
        return {'state':found}
    dest, fields = found
    cookie = cookie_for(headers, config['url'], dest)
    if cookie is None:
        return {'state':'manual'}
    signal = captive_signal(code, interface, src, config['url'], fetch)
    if signal == 'foreign' or (signal == 'none' and message.get('directPortal') is not True):
        return {'state':'unknown'}
    if operation == 'status':
        return {'state':'signin-required' if signal == 'approved' else 'form-detected'}

    user = message.get('username')
    pwd = message.get('password')
    if not (isinstance(user,str) and isinstance(pwd,str) and 0 < len(user) <= 4096 and 0 < len(pwd) <= 4096):
        return {'state':'manual'}
    # Refresh route and online state immediately before releasing credentials.
    if wire(interface) != info or identify(interface, p.hostname) != fingerprint:
        return {'state':'unapproved'}
    if online(interface, src, fetch):
        return {'state':'online'}
    if wire(interface) != info or identify(interface, p.hostname) != fingerprint:
        return {'state':'unapproved'}
    body = urlencode([(name, user if kind == 'user' else pwd if kind == 'password' else value)
                      for name, kind, value in fields]).encode('ascii')
    try:
        result, headers, reply = fetch(interface, src, dest, body, cookie)
        if result in (401,403) or REJECTED.search(reply.decode('utf-8', errors='ignore')):
            return {'state':'rejected'}
        if not 200 <= result < 400:
            return {'state':'unverified'}
    except (OSError, ValueError, http.client.HTTPException):
        return {'state':'unverified'}
    if online(interface, src, fetch):
        return {'state':'success'}
    return {'state':'submitted'}


def read_packet(read):
    header = read(4)
    if len(header) != 4:
        raise ValueError("invalid native message size")
    length, = struct.unpack('=I', header)
    if not 0 < length <= 30_000:
        raise ValueError("invalid native message size")
    payload = read(length)
    if len(payload) != length:
        raise ValueError("incomplete native message")
    return json.loads(payload)


def write_packet(write, result):
    encoded = json.dumps(result, separators=(',',':')).encode('utf-8')
    write(struct.pack('=I', len(encoded)) + encoded)


def main():
    if sys.platform == 'win32':
        import msvcrt
        msvcrt.setmode(sys.stdin.fileno(), os.O_BINARY)
        msvcrt.setmode(sys.stdout.fileno(), os.O_BINARY)
        if len(sys.argv) == 2 and sys.argv[1] == '--list-adapters':
            for row in windows_adapters():
                if isinstance(row.get('ifIndex'), int):
                    print(f"{row['ifIndex']}  {row.get('Name', 'Ethernet')}")
            return
    if len(sys.argv) == 2 and sys.argv[1] == '--approve':
        interface = input('Wired adapter index (number): ' if sys.platform == 'win32' else 'Wired interface (e.g. en5): ').strip()
        url = input('Trusted captive portal URL: ').strip()
        p = portal(url)
        info = adapter(interface)
        if info is None:
            sys.exit('No active IPv4 address on that wired adapter.')
        source, mac = info
        try:
            request(interface, source, url)
        except (OSError, ValueError, http.client.HTTPException):
            sys.exit('Could not contact the approved portal through the selected adapter.')
        fingerprint = neighbor(interface, p.hostname)
        if not fingerprint:
            sys.exit('Could not verify the portal’s wired next hop; nothing was approved.')
        os.umask(0o077)
        with CONFIG.open('w') as file:
            json.dump({'url':url,'interface':interface,'adapter_mac':mac,'neighbor':fingerprint}, file)
        print('Saved wired adapter and portal approval; no password was requested or stored.')
        return
    try:
        msg = read_packet(sys.stdin.buffer.read)
        if isinstance(msg, dict) and msg.get('op') == 'route' and set(msg) == {'op'}:
            result = {'route': default_route_media()}
        else:
            config = json.loads(CONFIG.read_text())
            result = evaluate(config, msg)
    except Exception:
        result = {'state':'helper-error'}
    write_packet(sys.stdout.buffer.write, result)
    sys.stdout.buffer.flush()


if __name__ == '__main__':
    main()
