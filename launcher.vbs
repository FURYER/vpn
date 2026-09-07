Set WshShell = CreateObject("WScript.Shell")
WshShell.CurrentDirectory = "C:\Users\furye\Desktop\vpn\generic-wrapper"
WshShell.Run "node_modules\.bin\electron .", 0, False
