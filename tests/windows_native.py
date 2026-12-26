import io
import runpy
import socket
import struct
import unittest
from pathlib import Path
from unittest.mock import patch

module = runpy.run_path(str(Path(__file__).parents[1] / 'mac-helper' / 'lan_host.py'))
packet = module['write_packet']
read = module['read_packet']
bind = module['bound_connect']

class WindowsTests(unittest.TestCase):
    def test_adapter(self):
        query = lambda _: {'mac':'0A-20-33-40-50-60','ip':['192.168.7.8']}
        self.assertEqual(module['windows_adapter']('25',query=query),('192.168.7.8','0a:20:33:40:50:60'))
        self.assertIsNone(module['windows_adapter']('25',query=lambda _: {'mac':'0A-20-33-40-50-60','ip':['192.168.7.8','192.168.7.9']}))
        self.assertIsNone(module['windows_adapter']('25',query=lambda _: {'mac':'0A-20-33-40-50-60','ip':['169.254.2.3']}))
        for value in ('en0','1; cmd','123456789','0'):
            with self.assertRaises(ValueError):
                module['windows_adapter'](value,query=lambda _: self.fail('unexpected query'))

    def test_neighbor(self):
        def fixture(script):
            self.assertIn("Find-NetRoute -InterfaceIndex $i",script)
            self.assertIn("Get-NetNeighbor -InterfaceIndex $i",script)
            return {'ip':'192.168.7.1','mac':'0A-20-33-40-50-60'}
        self.assertEqual(module['windows_neighbor']('25','192.168.70.8',query=fixture),
                         ('192.168.7.1','0a:20:33:40:50:60'))
        self.assertIsNone(module['windows_neighbor']('25','192.168.70.8',query=lambda _: {}))

    def test_routes(self):
        for a,result in [([{'kind':6,'physical':True}],'ethernet'),([{'kind':6,'physical':False}],'unknown'),
                         ([{'kind':71,'physical':True}],'wifi'),([{'kind':131,'physical':False}],'tunnel'),
                         ([{'kind':6,'physical':True},{'kind':71,'physical':True}],'mixed'),([],'unknown')]:
            self.assertEqual(module['windows_default_route'](query=lambda _:a),result)

    def test_socket_only_uses_confirmed_interface_and_source(self):
        events=[]
        class Fake:
            def settimeout(self,value): pass
            def setsockopt(self,level,opt,value): events.append((level,opt,value))
            def getsockopt(self,*args): return 25
            def bind(self,address): events.append(('bind',address))
            def connect(self,address): events.append(('connect',address))
            def getsockname(self): return ('192.168.7.8',1234)
            def close(self): events.append(('closed',))
        with patch('sys.platform','win32'), patch('socket.socket',return_value=Fake()):
            bind('25','192.168.7.8',['192.168.70.8'],80)
        self.assertEqual(events,[(socket.IPPROTO_IP,31,struct.pack('!I',25)),('bind',('192.168.7.8',0)),('connect',('192.168.70.8',80))])
        events.clear()
        with patch('sys.platform','win32'), patch('socket.socket',return_value=Fake()):
            with self.assertRaises(OSError):
                bind('24','192.168.7.8',['192.168.70.8'],80)
        self.assertNotIn(('connect',('192.168.70.8',80)),events)

    def test_stdio_framing(self):
        pipe=io.BytesIO()
        message={'op':'route'}
        packet(pipe.write,message)
        pipe.seek(0)
        self.assertEqual(read(pipe.read),message)

if __name__=='__main__': unittest.main()
