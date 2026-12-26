import runpy
import unittest
from unittest.mock import patch
from pathlib import Path
route = runpy.run_path(str(Path(__file__).parents[1] / "mac-helper" / "lan_host.py"))["default_route_media"]
class Routes(unittest.TestCase):
    @patch("sys.platform", "darwin")
    def test_media(self):
        ports = "Hardware Port: Wi-Fi\nDevice: en0\n\nHardware Port: USB 10/100/1000 LAN\nDevice: en8\n"
        for v4,v6,expected in [("en0",None,"wifi"),("en8",None,"ethernet"),(None,"en8","ethernet"),("en0","en8","mixed"),
                               ("utun2",None,"tunnel"),(None,None,"unknown"),("en99",None,"unknown")]:
            def fixture(argv):
                if argv[0].endswith("/networksetup"):
                    return ports
                dev = v4 if "-inet" in argv else v6
                return f"   interface: {dev}\n" if dev else ""
            with self.subTest(v4=v4,v6=v6):
                self.assertEqual(route(command=fixture),expected)
if __name__=="__main__": unittest.main()
