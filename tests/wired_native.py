import contextlib
import http.server
import importlib.util
import io
import threading
import unittest
from email.message import Message
from pathlib import Path
from unittest.mock import patch
from urllib.parse import parse_qs

spec = importlib.util.spec_from_file_location('wired_host', Path(__file__).parents[1]/'mac-helper'/'lan_host.py')
host = importlib.util.module_from_spec(spec)
spec.loader.exec_module(host)
URL = 'http://192.168.1.3:8002/index.php?zone=lan'
FORM = """<html><form method="post" action="/index.php?zone=lan">
<input name="auth_user"><input name="auth_pass" type="password">
<input name="csrf" value="fixture +&" type="hidden">
<input name="accept" type="submit" value="Continue"></form></html>"""
CONFIG = dict(url=URL, interface='en5', adapter_mac='00:00:00:01:02:03', neighbor=['192.168.1.1','ab:cd:ef:00:01:02'])
SRC = '192.168.1.23'


def headers(location=None, cookie=None):
    result=Message()
    result['Content-Type']='text/html; charset=UTF-8'
    if location: result['Location']=location
    if cookie: result['Set-Cookie']=cookie
    return result


class Portal:
    state='need-login'
    assertion = None
    canary = 'approved'
    page=FORM
    cookie=None
    code=200
    after_login='online'
    posts=None
    requests=None
    def __init__(self):
        self.posts=[]
        self.requests=[]
    def fetch(self, interface, src, url, data=None, cookie=''):
        assert (interface,src)==('en5',SRC)
        self.requests.append((url,data is not None))
        if data is not None:
            self.posts.append((url,parse_qs(data.decode()),cookie))
            self.state=self.after_login
            return 302, headers(), b''
        if url.startswith('https://'):
            if self.state == 'online':
                return (204,headers(),b'') if 'gstatic' in url else (200,headers(),b'success\n')
            raise OSError("No wired internet")
        if url==host.CANARY:
            if self.canary=='foreign':
                return 302, headers("http://192.168.19.1/fake"), b''
            if self.canary=='approved':
                return 302, headers(URL), b''
            raise OSError("No redirect")
        assert url==URL
        return self.code, headers(cookie=self.cookie), self.page.encode()


class HostCases(unittest.TestCase):
    def run_host(self, portal, op='status', direct=False, adapter=(SRC,CONFIG['adapter_mac']), neighbor=CONFIG['neighbor']):
        message = dict(url=URL,op=op,directPortal=direct)
        if op=='login': message.update(username='dummy&name',password='dummy+value')
        return host.evaluate(CONFIG,message,wire=lambda _:adapter,identify=lambda *_:list(neighbor) if neighbor else None,fetch=portal.fetch)

    def assert_state(self, portal, expected, **kwargs):
        self.assertEqual(self.run_host(portal,**kwargs), {'state':expected})

    def test_already_online_never_touches_portal(self):
        p=Portal(); p.state='online'
        self.assert_state(p,'online',op='login',direct=True)
        self.assertEqual(p.posts,[])
        self.assertFalse(any(url==URL for url,_ in p.requests))

    def test_wired_signin_and_verify(self):
        p=Portal()
        self.assert_state(p,'signin-required')
        self.assertEqual(p.posts,[])
        self.assert_state(p,'success',op='login')
        self.assertEqual(p.posts,[(URL,{'auth_user':['dummy&name'],'auth_pass':['dummy+value'],
                                      'csrf':['fixture +&'],'accept':['Continue']},'')])
        self.assert_state(p,'online',op='login')
        self.assertEqual(len(p.posts),1)

    def test_unverified_never_reported_success(self):
        p=Portal(); p.after_login='need-login'
        self.assert_state(p,'submitted',op='login')
        self.assertEqual(len(p.posts),1)

    def test_no_redirect_requires_opt_in_and_form(self):
        p=Portal(); p.canary='absent'
        self.assert_state(p,'unknown',op='login')
        self.assert_state(p,'form-detected',direct=True)
        self.assertEqual(p.posts,[])
        self.assert_state(p,'success',op='login',direct=True)

    def test_foreign_redirect_overrides_opt_in(self):
        p=Portal(); p.canary='foreign'
        self.assert_state(p,'unknown',op='login',direct=True)
        self.assertEqual(p.posts,[])

    def test_canary_511_is_not_portal_approval(self):
        p=Portal()
        f=p.fetch
        p.fetch=lambda interface,src,url,**kwargs: (
            (511, {}, b'') if url==host.CANARY else f(interface,src,url,**kwargs))
        self.assert_state(p,'unknown',op='login')
        self.assertEqual(p.posts,[])

    def test_explicit_511(self):
        p=Portal(); p.code=511; p.canary='absent'
        self.assert_state(p,'success',op='login')

    def test_no_wire_wrong_adapter_or_wrong_gateway(self):
        p=Portal()
        self.assert_state(p,'disconnected',op='login',adapter=None)
        self.assert_state(p,'unapproved',op='login',adapter=(SRC,'00:00:00:00:00:00'))
        self.assert_state(p,'unapproved',op='login',neighbor=['192.168.1.1','00:00:00:00:00:00'])
        self.assertEqual(p.posts,[])

    def test_route_switch_just_before_post(self):
        p=Portal(); neighbors=iter([CONFIG['neighbor'],CONFIG['neighbor'],None])
        msg=dict(url=URL,op='login',username='dummy',password='dummy')
        result=host.evaluate(CONFIG,msg,wire=lambda _:(SRC,CONFIG['adapter_mac']),identify=lambda *_:next(neighbors),fetch=p.fetch)
        self.assertEqual(result,{'state':'unapproved'})
        self.assertEqual(p.posts,[])

    def test_challenge_scripts_foreign_action_invalid_controls(self):
        for page in [FORM.replace('</form>','<input name="otp"></form>'),
                     FORM.replace('</form>','<script src="/form.js"></script></form>'),
                     FORM.replace('action="/index.php?zone=lan"','action="http://192.168.19.1/fake"'),
                     FORM.replace('method="post"','method="get"'),
                     FORM.replace('<input name="auth_pass"','<input name="auth_user"><input name="auth_pass"'),
                     FORM.replace('value="Continue"','formaction="/new" value="Continue"')]:
            p=Portal(); p.page=page
            self.assert_state(p,'manual',op='login',direct=True)
            self.assertEqual(p.posts,[])
        p=Portal(); p.cookie='dangling=id; HttpOnly'
        self.assert_state(p,'manual',op='login',direct=True)
        self.assertEqual(p.posts,[])

    def test_framing_roundtrip_and_truncation(self):
        buf=io.BytesIO()
        host.write_packet(buf.write,{'state':'online'})
        self.assertEqual(host.read_packet(io.BytesIO(buf.getvalue()).read),{'state':'online'})
        with self.assertRaises(ValueError):
            host.read_packet(io.BytesIO(buf.getvalue()[:-1]).read)

    @unittest.skipUnless(host.sys.platform == 'linux', 'Linux fail-closed check')
    def test_production_transport_refuses_to_connect_on_linux(self):
        with self.assertRaises(RuntimeError):
            host.bound_connect('eth0','127.0.0.1',['127.0.0.1'],80)


if __name__=='__main__': unittest.main()
