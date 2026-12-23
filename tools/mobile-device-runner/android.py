#!/usr/bin/env python3
"""Tiny Android UI driver: every argument is one step.

  tap:TEXT  tap~TEXT (contains)  tapn:N:TEXT  type:TEXT  pw (types the test password)
  clear  back  enter  hide  down  up  pull  wait:SECS  see:TEXT  no:TEXT  dump  shot:NAME  open:URL  launch  stop
"""
import re, subprocess, sys, time, pathlib, html
ROOT = pathlib.Path(__file__).resolve().parent
ADB = [str(pathlib.Path.home() / 'Library/Android/sdk/platform-tools/adb'), '-s', 'emulator-5570']
PKG = 'com.umrahconnects.mobile'

def sh(*a, timeout=60, binary=False):
    for i in range(4):
        try: r = subprocess.run([*ADB, *a], capture_output=True, timeout=timeout); break
        except subprocess.TimeoutExpired: print('  (emulator slow, retrying)')
    else: print('emulator not responding'); sys.exit(3)
    return r.stdout if binary else r.stdout.decode(errors='replace')

def nodes():
    for _ in range(4):
        sh('shell', 'uiautomator', 'dump', '/sdcard/ui.xml')
        x = sh('exec-out', 'cat', '/sdcard/ui.xml')
        if '<node' in x: break
        time.sleep(1)
    out = []
    for m in re.finditer(r'<node [^>]*>', x):
        a = dict(re.findall(r'([\w-]+)="([^"]*)"', m.group(0)))
        t = html.unescape(a.get('text') or '').strip(); d = html.unescape(a.get('content-desc') or '').strip()
        b = list(map(int, re.findall(r'-?\d+', a.get('bounds', '')))) or [0, 0, 0, 0]
        if b[2] <= b[0] or b[3] <= b[1]: continue
        out.append(dict(t=t, d=d, b=b, cls=a.get('class', '').split('.')[-1], click=a.get('clickable') == 'true',
                        en=a.get('enabled') == 'true', pkg=a.get('package'), foc=a.get('focused') == 'true'))
    return out

def find(text, contains=False, n=0, tries=6):
    for _ in range(tries):
        ns = nodes(); lo = text.lower()
        hit = [k for k in ns if (lo in (k['t'] + '|' + k['d']).lower() if contains else lo in (k['t'].lower(), k['d'].lower()))]
        if len(hit) > n: return hit[n]
        time.sleep(1)
    return None

def tap(k):
    x = (k['b'][0] + k['b'][2]) // 2; y = (k['b'][1] + k['b'][3]) // 2
    sh('shell', 'input', 'tap', str(x), str(y)); time.sleep(1.2)

def type_text(s):
    s = re.sub(r'([\\\'"`$&|;<>()*?!#~\[\]{}])', r'\\\1', s).replace(' ', '%s')
    sh('shell', 'input', 'text', s); time.sleep(.6)

def field(label):
    # The input just under a label that starts with this text; scrolls the sheet if it is out of view.
    for _ in range(5):
        ns = nodes(); lab = next((k for k in ns if k['cls'] != 'EditText' and k['t'].lower().startswith(label.lower())), None)
        if lab:
            c = [k for k in ns if k['cls'] == 'EditText' and 0 <= k['b'][1] - lab['b'][3] < 60 and k['b'][0] <= lab['b'][0] + 40 and k['b'][2] > lab['b'][0]]
            if c: return min(c, key=lambda k: abs(k['b'][0] - lab['b'][0]))
        sh('shell', 'input', 'swipe', '540', '1300', '540', '900', '300'); time.sleep(1)
    return None

def dump():
    last = None
    for k in nodes():
        if k['pkg'] == 'com.android.systemui': continue
        lab = k['t'] or (f"[{k['d']}]" if k['d'] else '')
        if k['cls'] == 'EditText': lab = f"<input {lab}>"
        if lab and lab != last:
            print(f"  {lab}{'' if k['en'] else ' (disabled)'}  @{(k['b'][0]+k['b'][2])//2},{(k['b'][1]+k['b'][3])//2}")
        last = lab

def fail(msg):
    print('FAIL', msg); dump(); shot('fail-' + str(int(time.time()))); sys.exit(1)

def shot(name):
    p = ROOT / 'shots' / f'android-{name}.png'; p.write_bytes(sh('exec-out', 'screencap', '-p', binary=True)); print('shot', p)

for st in sys.argv[1:]:
    op, _, arg = st.partition(':')
    if st.startswith('tap~'):
        k = find(st[4:], True); k and tap(k) or (k or fail(st))
    elif op == 'tap':
        k = find(arg); k and tap(k) or (k or fail(st))
    elif op == 'tapn':
        n, _, t = arg.partition(':'); k = find(t, n=int(n)); k and tap(k) or (k or fail(st))
    elif op == 'fill':
        lab, _, v = arg.partition('='); k = field(lab)
        if not k: fail(st)
        tap(k)
        if k['t']: sh('shell', 'input', 'keyevent', 'KEYCODE_MOVE_END'); sh('shell', 'input', 'keyevent', *['67'] * len(k['t']))
        type_text(v)
    elif op == 'at': x, y = arg.split(','); sh('shell', 'input', 'tap', x, y); time.sleep(1.2)
    elif op == 'type': type_text(arg)
    elif op == 'pw': type_text(re.search(r'^DEMO_PASSWORD=(.*)$', (ROOT.parent / 'platform/api/.env').read_text(), re.M).group(1))
    elif op == 'clear':
        sh('shell', 'input', 'keyevent', 'KEYCODE_MOVE_END'); sh('shell', 'input', 'keyevent', *['67'] * 60)
    elif op == 'back': sh('shell', 'input', 'keyevent', '4'); time.sleep(1.2)
    elif op == 'enter': sh('shell', 'input', 'keyevent', '66'); time.sleep(1)
    elif op == 'hide':
        if 'mInputShown=true' in sh('shell', 'dumpsys', 'input_method'): sh('shell', 'input', 'keyevent', '4'); time.sleep(.8)
    elif op == 'down': sh('shell', 'input', 'swipe', '540', '1700', '540', '700', '400'); time.sleep(1)
    elif op == 'up': sh('shell', 'input', 'swipe', '540', '800', '540', '1800', '400'); time.sleep(1)
    elif op == 'pull': sh('shell', 'input', 'swipe', '540', '700', '540', '1700', '500'); time.sleep(2)
    elif op == 'wait': time.sleep(float(arg))
    elif op == 'see':
        find(arg, True) and print('ok  see', arg) or (find(arg, True, tries=1) or fail(st))
    elif op == 'no': print('ok  absent' if not find(arg, True, tries=1) else 'FAIL present', arg)
    elif op == 'dump': print('--'); dump()
    elif op == 'shot': shot(arg)
    elif op == 'open': sh('shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', f"'{arg}'", PKG); time.sleep(3)
    elif op == 'launch': sh('shell', 'am', 'start', '-n', f'{PKG}/.MainActivity'); time.sleep(4)
    elif op == 'stop': sh('shell', 'am', 'force-stop', PKG); time.sleep(1)
    else: print('unknown step', st); sys.exit(2)
