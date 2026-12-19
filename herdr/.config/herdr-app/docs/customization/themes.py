import json, os, sys
out = sys.argv[1]
# Each theme: terminal base + panel overrides. Panel keys are Herdr's theme() names.
T = {
 "carbon": dict(  # neutral zinc black, violet used sparingly
  bg="#0B0B0D", fg="#E4E4E7", sel="#2A2540", cur="#A78BFA",
  ansi=["#27272A","#F87171","#4ADE80","#FBBF24","#60A5FA","#C4B5FD","#5EEAD4","#D4D4D8",
        "#64646C","#FCA5A5","#86EFAC","#FCD34D","#93C5FD","#DDD6FE","#99F6E4","#FAFAFA"],
  c=dict(canvas="#0B0B0D",chrome="#101012",surface="#18181B",popover="#1C1C1F",raised="#1C1C1F",
         hover="#222225",selected="#27272A",border="#27272A",input="#52525B",
         foreground="#FAFAFA",muted="#A1A1AA",dim="#71717A",
         accent="#A78BFA",accent_foreground="#0B0B0D",solid="#FAFAFA",solid_foreground="#0B0B0D",
         working="#A78BFA",blocked="#FBBF24",done="#4ADE80",idle="#71717A",unknown="#52525B")),
 "glacier": dict(  # blue-gray alpine dusk, ice accent
  bg="#0E141B", fg="#D6E0EA", sel="#1E3A50", cur="#7DD3FC",
  ansi=["#233040","#F28B8B","#7FD4A8","#E9CF8A","#7DB4F5","#B9A3F0","#7DD3FC","#C3CEDA",
        "#5B6C7F","#F7A8A8","#9FE3C0","#F2DDA6","#A3CBFA","#CFBEF6","#A5E3FD","#EEF3F8"],
  c=dict(canvas="#0B1117",chrome="#111922",surface="#16202B",popover="#1A2532",raised="#1A2532",
         hover="#1F2C3A",selected="#253445",border="#223041",input="#3A4C61",
         foreground="#EEF3F8",muted="#9AABBD",dim="#6A7D92",
         accent="#7DD3FC",accent_foreground="#0B1117",solid="#EEF3F8",solid_foreground="#0E141B",
         working="#7DD3FC",blocked="#E9CF8A",done="#7FD4A8",idle="#6A7D92",unknown="#4A5C70")),
 "monochrome": dict(  # grayscale; states stay readable through lightness + text labels
  bg="#0A0A0A", fg="#D9D9D9", sel="#333333", cur="#FAFAFA",
  ansi=["#262626","#D9A3A3","#B3CDB3","#D9CFA8","#A8B8CC","#C2B5CC","#A8C7C7","#C8C8C8",
        "#656565","#E6BFBF","#CCE0CC","#E6DFC2","#C5D1E0","#D6CDE0","#C5DADA","#FAFAFA"],
  c=dict(canvas="#0A0A0A",chrome="#0F0F0F",surface="#161616",popover="#1A1A1A",raised="#1A1A1A",
         hover="#202020",selected="#2A2A2A",border="#242424",input="#4A4A4A",
         foreground="#FAFAFA",muted="#A3A3A3",dim="#737373",
         accent="#FAFAFA",accent_foreground="#0A0A0A",solid="#FAFAFA",solid_foreground="#0A0A0A",
         working="#E5E5E5",blocked="#E6BFBF",done="#B3CDB3",idle="#737373",unknown="#525252")),
 "space-graphite": dict(  # Apple Space Black, soft slate accent
  bg="#161618", fg="#E5E5EA", sel="#33373F", cur="#94A3B8",
  ansi=["#2C2C2F","#FF6961","#63D489","#F5C451","#6CA8F5","#B79CF2","#5FC9D9","#D1D1D6",
        "#6B6B6E","#FF8A84","#86E0A4","#F8D47C","#93C0F8","#CDB8F6","#88D9E5","#F5F5F7"],
  c=dict(canvas="#131315",chrome="#1C1C1E",surface="#232326",popover="#2A2A2D",raised="#2A2A2D",
         hover="#2E2E31",selected="#363639",border="#2C2C2F",input="#48484A",
         foreground="#F5F5F7",muted="#98989F",dim="#6C6C70",
         accent="#94A3B8",accent_foreground="#161618",solid="#F5F5F7",solid_foreground="#161618",
         working="#94A3B8",blocked="#F5C451",done="#63D489",idle="#6C6C70",unknown="#48484A")),
 "porsche": dict(  # deep black, warm-neutral greys, racing red only where it matters
  bg="#0A0A0A", fg="#E6E3DF", sel="#3A1614", cur="#FF3B30",
  ansi=["#262423","#FF453A","#5DD68C","#FFC24B","#5E9BF0","#C58AF0","#4FC7C2","#CFCAC4",
        "#696561","#FF6B62","#82E2A7","#FFD27A","#8AB6F5","#D6AAF5","#7AD6D2","#F5F2EE"],
  c=dict(canvas="#080808",chrome="#0F0F0F",surface="#161515",popover="#1C1B1A",raised="#1C1B1A",
         hover="#222120",selected="#2A2827",border="#232120",input="#4A4643",
         foreground="#F5F2EE",muted="#A6A09A",dim="#736E69",
         accent="#FF3B30",accent_foreground="#0A0A0A",solid="#F5F2EE",solid_foreground="#0A0A0A",
         working="#F5F2EE",blocked="#FF3B30",done="#5DD68C",idle="#736E69",unknown="#4A4643")),
 "alpine": dict(  # dark forest floor, soft moss accent
  bg="#0D1411", fg="#D7E3DB", sel="#1E3A2A", cur="#86EFAC",
  ansi=["#213027","#EC8A7E","#86EFAC","#E3CC7E","#7BAEDC","#B5A0DC","#72CDB8","#C2D1C7",
        "#586E60","#F2A79D","#A8F4C3","#ECDA9F","#9DC4E6","#CBBCE6","#97DCCB","#EEF5F0"],
  c=dict(canvas="#0A100D",chrome="#101914",surface="#15211B",popover="#1A2820",raised="#1A2820",
         hover="#1F2F26",selected="#25382D",border="#213027",input="#3D5446",
         foreground="#EEF5F0",muted="#9BB0A3",dim="#6B8273",
         accent="#86EFAC",accent_foreground="#0A100D",solid="#EEF5F0",solid_foreground="#0D1411",
         working="#86EFAC",blocked="#E3CC7E",done="#72CDB8",idle="#6B8273",unknown="#4A6152")),
 "champagne": dict(  # warm black, muted gold
  bg="#0F0D0B", fg="#E3DCCF", sel="#3A3020", cur="#D6B77A",
  ansi=["#2A251F","#D98A7A","#A6C48A","#D6B77A","#8FA8C8","#C2A0C0","#8CBFB0","#D1C8B8",
        "#6D6559","#E3A596","#BCD4A6","#E3CB9C","#ABBFD8","#D2B8D0","#A9D0C4","#F2ECE1"],
  c=dict(canvas="#0C0A08",chrome="#14110E",surface="#1B1814",popover="#211D18",raised="#211D18",
         hover="#27221C",selected="#2F2921",border="#2A251F",input="#4D4539",
         foreground="#F2ECE1",muted="#ADA391",dim="#7D7464",
         accent="#D6B77A",accent_foreground="#14110E",solid="#F2ECE1",solid_foreground="#0F0D0B",
         working="#D6B77A",blocked="#D98A7A",done="#A6C48A",idle="#7D7464",unknown="#5A5246")),
 "vintrack": dict(  # dark petrol, teal accent
  bg="#0B1416", fg="#D3E6E6", sel="#12403C", cur="#2DD4BF",
  ansi=["#1E3439","#F07F7F","#5EE0A0","#F0C860","#5FA8E8","#A99BEF","#2DD4BF","#BFD6D6",
        "#516E74","#F5A0A0","#8AEBBB","#F5D88E","#8CC2F0","#C4BAF4","#6EE4D4","#ECF7F7"],
  c=dict(canvas="#091012",chrome="#0E1A1D",surface="#132226",popover="#172A2F",raised="#172A2F",
         hover="#1B3136",selected="#203A40",border="#1C3237",input="#36565C",
         foreground="#ECF7F7",muted="#93B1B3",dim="#62807F",
         accent="#2DD4BF",accent_foreground="#071012",solid="#ECF7F7",solid_foreground="#0B1416",
         working="#2DD4BF",blocked="#F0C860",done="#5EE0A0",idle="#62807F",unknown="#46646A")),
 "claude": dict(  # warm charcoal, terracotta
  bg="#1A1917", fg="#E8E4DC", sel="#4A3027", cur="#D97757",
  ansi=["#34322E","#E0705F","#9CC08A","#E0B868","#7FA3C8","#B795C8","#7FB8AE","#D2CDC3",
        "#6F6B63","#E8907F","#B4D0A5","#E8CA8E","#A0BBD8","#CBB0D8","#A0CCC4","#F4F1EA"],
  c=dict(canvas="#161513",chrome="#1F1E1C",surface="#262522",popover="#2C2A27",raised="#2C2A27",
         hover="#32302C",selected="#3A3733",border="#34322E",input="#55514A",
         foreground="#F4F1EA",muted="#A8A39A",dim="#7A766E",
         accent="#D97757",accent_foreground="#1A1917",solid="#F4F1EA",solid_foreground="#1A1917",
         working="#D97757",blocked="#E0B868",done="#9CC08A",idle="#7A766E",unknown="#55514A")),
 "midnight": dict(  # near-black navy, quiet indigo
  bg="#0A0D18", fg="#D8DCEC", sel="#252B5A", cur="#818CF8",
  ansi=["#1E2540","#F08A9A","#7ED6A8","#E8CB82","#7AA2F7","#A89CF5","#79C8E0","#C4C9DE",
        "#5E6686","#F5A8B5","#A0E3C0","#F0DAA5","#9DBBFA","#C2B9F8","#9DD8EA","#EEF0F8"],
  c=dict(canvas="#080A13",chrome="#0D1120",surface="#131830",popover="#171D38",raised="#171D38",
         hover="#1B2240",selected="#222A4D",border="#1E2540",input="#3A4468",
         foreground="#EEF0F8",muted="#9AA1BD",dim="#687092",
         accent="#818CF8",accent_foreground="#0A0D18",solid="#EEF0F8",solid_foreground="#0A0D18",
         working="#818CF8",blocked="#E8CB82",done="#7ED6A8",idle="#687092",unknown="#4A5375")),
 "oled": dict(  # pure black, structure from hairlines only
  bg="#000000", fg="#E0E0E0", sel="#2A2A2A", cur="#FFFFFF",
  ansi=["#1A1A1A","#FF6B6B","#5FE08A","#FFD166","#6AA8FF","#C49BFF","#5FD8D8","#CCCCCC",
        "#626262","#FF8F8F","#8AEBAA","#FFDD8C","#94C0FF","#D6B8FF","#8AE4E4","#FFFFFF"],
  c=dict(canvas="#000000",chrome="#000000",surface="#0A0A0A",popover="#111111",raised="#111111",
         hover="#161616",selected="#1F1F1F",border="#1C1C1C",input="#3A3A3A",
         foreground="#FFFFFF",muted="#9A9A9A",dim="#666666",
         accent="#FFFFFF",accent_foreground="#000000",solid="#FFFFFF",solid_foreground="#000000",
         working="#FFFFFF",blocked="#FFD166",done="#5FE08A",idle="#666666",unknown="#3A3A3A")),
}
for name, t in T.items():
    doc = {"background": t["bg"], "foreground": t["fg"], "selection": t["sel"], "cursor": t["cur"],
           "ansi": t["ansi"], "colors": t["c"]}
    assert len(t["ansi"]) == 16
    with open(os.path.join(out, name + ".json"), "w") as f:
        json.dump(doc, f, indent=2); f.write("\n")
print("wrote", len(T))
