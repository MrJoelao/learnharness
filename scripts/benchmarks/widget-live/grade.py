"""Blind correctness grading: grade.py <shotsDir> <files...>. The grader sees the spec, the document and screenshots, not the arm."""
import json,re,subprocess,sys,os,shutil,tempfile,hashlib
from concurrent.futures import ThreadPoolExecutor
shots,files=sys.argv[1],sys.argv[2:]
specs=json.loads(subprocess.check_output(["node","--import","tsx","-e","import('./scripts/benchmarks/widget-live/specs.ts').then(m=>console.log(JSON.stringify(m.SPECS)))"]))
def grade(f):
    name=os.path.basename(f)[:-5]; spec=name.split('-')[1]
    d=tempfile.mkdtemp(prefix="grade-"); shutil.copy(f,d+"/widget.html")
    for i in ("0","ranges","end"): shutil.copy(f"{shots}/{name}.{i}.png",f"{d}/{i}.png")
    p=f"""Grade a teaching widget generated from this spec:
{json.dumps(specs[spec])}
Read widget.html (its source; a shared host runtime may come first) and the screenshots 0.png (initial), ranges.png (all sliders at max) and end.png (after clicking every button once). Trace the code for the default state, the slider extremes and every case the spec names. Judge what a learner would see.
major = teaches something false or a required control/interaction/element is missing or broken. minor = cosmetic, or a small omission.
Reply with only JSON: {{"major":["..."],"minor":["..."],"looks":1-5}}. looks = visual quality and legibility."""
    r=subprocess.run(["claude","-p",p,"--model","sonnet","--effort","medium","--tools","Read","--allowedTools","Read","--setting-sources","","--strict-mcp-config","--no-session-persistence"],cwd=d,capture_output=True,text=True,timeout=600)
    m=re.search(r"\{.*\}",r.stdout,re.S)
    try: g=json.loads(m.group(0))
    except Exception: g={"error":(r.stdout+r.stderr)[-300:]}
    return {"name":name,**g}
with ThreadPoolExecutor(8) as ex:
    for g in ex.map(grade,files): print(json.dumps(g),flush=True)
