Set WshShell = CreateObject("WScript.Shell")
WshShell.CurrentDirectory = "C:\Users\furye\Desktop\vpn\generic-wrapper"
WshShell.Run "node_modules\.bin\electron . --minimized", 0, False
