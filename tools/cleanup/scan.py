#!/usr/bin/env python3
"""Cross-platform breadth-then-depth disk scan. Read-only. Outputs JSON.
Usage: scan.py ROOT [--min-gb 1] [--share 0.05] [--max-depth 8] [--stale-days 90]
       [--dupes] [--dupe-min-mb 50] [--big-mb 1000] [--old-days 365] [--jobs N] [--out f.json]
"""
import os, re, sys, json, time, stat, hashlib, argparse, shutil, platform
if sys.version_info < (3, 8): sys.exit("scan.py needs Python 3.8 or newer")
from concurrent.futures import ThreadPoolExecutor

ARTIFACTS = {"node_modules","target",".venv","venv","__pycache__",".next",".nuxt","dist","build",
             ".gradle",".dart_tool","Pods","DerivedData",".turbo",".parcel-cache",".pytest_cache",
             ".mypy_cache",".tox","cmake-build-debug","Library"}  # Library only counts under Unity proj
MARKERS = {"node_modules":"package.json","target":("Cargo.toml","pom.xml"),".venv":None,"venv":None,
           ".next":"package.json",".nuxt":"package.json","dist":"package.json","build":None,
           ".gradle":None,"Pods":"Podfile","Library":"ProjectSettings"}
CATEGORIES = [  # substring (lowercased, '/'-normalized) -> category
 ("docker","Docker/containers"),("containerd","Docker/containers"),("ext4.vhdx","WSL disk"),
 (".ollama","Ollama models"),("huggingface","HuggingFace cache"),("lm-studio","LM Studio models"),(".lmstudio","LM Studio models"),
 ("/.cache/pip","pip cache"),("/pip/cache","pip cache"),("/.cache/uv","uv cache"),("/uv/cache","uv cache"),
 ("conda/pkgs","conda pkgs"),("/.npm/_cacache","npm cache"),("npm-cache","npm cache"),("pnpm/store","pnpm store"),
 ("/.bun/install/cache","bun cache"),("yarn/berry/cache","yarn cache"),("/yarn/cache","yarn cache"),
 ("/.cargo/registry","cargo registry"),("/.gradle/caches","gradle cache"),("/.m2/repository","maven repo"),
 ("xcode/deriveddata","Xcode DerivedData"),("xcode/archives","Xcode archives"),("coresimulator","iOS simulators"),
 ("ios devicesupport","Xcode device support"),("android/sdk","Android SDK"),("/.android/avd","Android AVDs"),
 ("unity/cache","Unity cache"),("mobilesync/backup","iOS backups"),("apple computer/mobilesync","iOS backups"),
 ("/cache/","app cache"),("/caches/","app cache"),("code cache","Electron cache"),("gpucache","Electron cache"),
 ("service worker/cachestorage","browser/Electron cache"),("/logs/","logs"),("/var/log","logs"),
 ("windows/installer","Windows Installer cache (Never)"),("winsxs","WinSxS (use DISM)"),
 ("softwaredistribution/download","Windows Update cache"),("/var/lib/snapd","snaps"),("/var/lib/flatpak","flatpaks"),
 ("/.local/share/flatpak","flatpaks"),("/.local/share/trash","Trash"),("$recycle.bin","Recycle Bin"),("/.trash","Trash"),
 ("/.cursor/","Cursor data"),("/.codex/","Codex data"),("/.claude/","Claude data"),("worktrees","agent worktrees"),
]
SYSTEM_SKIP = {"/proc","/sys","/dev","/run","/System/Volumes/VM"}
ACCOUNT_PARENTS = {"users","home"}
SHARED_ACCOUNT_DIRS = {"shared","public"}
STALE_MIN_BYTES = 0.1e9
def other_user_home(path, home, osp=os.path):
    """True for another account's home: a folder directly under a users folder that is not ours and does not hold ours."""
    fold=lambda p: osp.normpath(p).lower() if osp.sep=="\\" else osp.normpath(p)
    path,home=fold(path),fold(home); parent,name=osp.split(path); grand=osp.dirname(parent)
    accounts=osp.basename(parent).lower() in ACCOUNT_PARENTS and (grand==osp.dirname(grand) or parent==osp.dirname(home))
    return accounts and name.lower() not in SHARED_ACCOUNT_DIRS and path!=home and not home.startswith(path+osp.sep)
def inside_other_user_home(path, home, osp=os.path):
    path=osp.abspath(path)
    while True:
        if other_user_home(path, home, osp): return True
        parent=osp.dirname(path)
        if parent==path: return False
        path=parent
# SENSITIVE_NAME: word for word the same as tools/t3ctl (tests/install_test.py checks). One path part, case-insensitive, after
# acronyms then camelCase are split ("HTTPAuth" -> "HTTP_Auth", "googleAuth" -> "google_Auth"): token, secret, credential, password, keys, .env, .ssh, .gnupg, "auth" as its own word
SENSITIVE_NAME = r"token|secret|credential|passw|keychain|private[-_.]?key|id_(?:rsa|dsa|ecdsa|ed25519)|\.env(?:rc)?(?![a-z])|\.pem$|\.p12$|\.pfx$|\.key$|^\.(?:ssh|gnupg|aws|netrc|npmrc|pypirc)$|(?:^|[^a-z0-9])o?auth(?!or(?!i[sz]))"
_SENSITIVE = re.compile(SENSITIVE_NAME, re.I)
_CAMEL_1 = re.compile(r"([A-Z]+)([A-Z][a-z])")
_CAMEL_2 = re.compile(r"([a-z0-9])([A-Z])")
def _sensitive_part(part):
    if not part: return False
    if not part.islower():
        part = _CAMEL_2.sub(r"\1_\2", _CAMEL_1.sub(r"\1_\2", part))
    return bool(_SENSITIVE.search(part))
def sensitive_path(rel):  # --dupes never opens or hashes a file whose path (below the scan root) has a sensitive part
    return any(_sensitive_part(part) for part in re.split(r"[\\/]+", rel) if part)

class Scanner:
    def __init__(s, a, root=""):
        s.a=a; s.root=root; s.errors=0; s.symlinks=0; s.hardlink_dupes=0; s.sparse={}; s.other_users=set(); s.home=os.path.realpath(os.path.expanduser("~"))
        s.big={}; s.stale=[]; s.files_for_dupes={}; s.now=time.time()
        s.min_expand=min(a.min_gb*1e9, 0.2e9)
        try: rst=os.stat(root) if root else os.stat(".")
        except OSError: rst=None
        s.has_blocks=hasattr(rst,"st_blocks")
        s.has_win_attrs=hasattr(rst,"st_file_attributes")
    def walk(s, path, dev, d=0, rel="", in_sensitive=False, check_accounts=None, top_only=False):
        """Single-pass walk returning (alloc_bytes, apparent_bytes, newest_mtime, child_entries, hardlinks, htot, happ)."""
        reg_tot=reg_app=htot=happ=0; newest=0; keep_kids=d<=s.a.max_depth; kids={} if keep_kids else None; hlinks={}
        try: it=os.scandir(path)
        except OSError: s.errors+=1; return 0,0,0,kids,hlinks,0,0
        dupes_on=s.a.dupes; dupe_min=s.a.dupe_min_mb*1e6; big_min=s.a.big_mb*1e6; old_sec=s.a.old_days*86400; now=s.now; min_exp=s.min_expand
        has_blocks=s.has_blocks; has_win_attrs=s.has_win_attrs
        if check_accounts is None:
            check_accounts=os.path.basename(os.path.normpath(path)).lower() in ACCOUNT_PARENTS
        with it:
            for e in it:
                try:
                    if e.is_symlink(): s.symlinks+=1; continue
                    st=e.stat(follow_symlinks=False)
                except OSError: s.errors+=1; continue
                if has_win_attrs and (st.st_file_attributes & 0x400): s.symlinks+=1; continue
                mode=st.st_mode
                if stat.S_ISDIR(mode):
                    if (st.st_dev and dev and st.st_dev!=dev) or e.path in SYSTEM_SKIP: continue
                    if check_accounts and other_user_home(e.path, s.home): s.other_users.add(e.path); continue
                    if top_only: continue  # parallel scan: subdirectories are walked by their own unit (see _walk_parallel)
                    child_rel=f"{rel}/{e.name}" if rel else e.name
                    child_sens=in_sensitive or (dupes_on and _sensitive_part(e.name))
                    stale_idx=len(s.stale)
                    t,ap,nw,ck,ch,c_htot,c_happ=s.walk(e.path, dev, d+1, child_rel, child_sens, e.name.lower() in ACCOUNT_PARENTS)
                    if e.name in ARTIFACTS and t>=STALE_MIN_BYTES and is_stale_artifact(e.path, nw, s.a.stale_days, now):
                        del s.stale[stale_idx:]
                        s.stale.append({"path":e.path,"gb":round(t/1e9,2),"idle_days":int((now-nw)/86400)})
                    if keep_kids: kids[e.path]=(t,ap,nw,ck if t>=min_exp else None)
                    reg_tot+=t-c_htot; reg_app+=ap-c_happ; newest=max(newest,nw)
                    if ch:
                        if len(ch)>len(hlinks):
                            hlinks,ch=ch,hlinks
                            htot,c_htot=c_htot,htot
                            happ,c_happ=c_happ,happ
                        for hk,hv in ch.items():
                            if hk in hlinks: s.hardlink_dupes+=1
                            else: hlinks[hk]=hv; htot+=hv[0]; happ+=hv[1]
                elif stat.S_ISREG(mode):
                    sz=st.st_size; al=st.st_blocks*512 if has_blocks else sz; newest=max(newest,st.st_mtime)
                    if st.st_nlink>1 and st.st_ino:
                        key=(st.st_dev,st.st_ino)
                        if key in hlinks: s.hardlink_dupes+=1; continue
                        hlinks[key]=(al,sz); htot+=al; happ+=sz
                    else:
                        reg_tot+=al; reg_app+=sz
                    if sz>4*al+(1<<20): s.sparse[e.path]=(sz,al)
                    if sz>=big_min and now-st.st_mtime>old_sec:
                        s.big[e.path]={"path":e.path,"gb":round(sz/1e9,2),"age_days":int((now-st.st_mtime)/86400)}
                    if dupes_on and sz>=dupe_min and not in_sensitive and not _sensitive_part(e.name):
                        s.files_for_dupes.setdefault(sz,set()).add(e.path)
        if not newest:
            try: newest=os.stat(path).st_mtime
            except OSError: pass
        return reg_tot+htot,reg_app+happ,newest,kids,hlinks,htot,happ

def category(p):
    q=p.replace("\\","/").lower()+"/"
    for k,c in CATEGORIES:
        if k in q: return c
    return None

def is_stale_artifact(p, newest, days, now):
    n=os.path.basename(p); par=os.path.dirname(p)
    if n not in ARTIFACTS: return False
    m=MARKERS.get(n)
    if m:
        ms=m if isinstance(m,tuple) else (m,)
        if not any(os.path.exists(os.path.join(par,x)) for x in ms): return False
    return now-newest>days*86400

def build_tree(sc, path, t, ap, nw, kids, d, root_total, a):
    node={"path":path,"gb":round(t/1e9,2),"apparent_gb":round(ap/1e9,2),
          "newest_days":int((sc.now-nw)/86400) if nw else None,"category":category(path),"children":[]}
    if not kids: return node
    for k,(kt,kap,knw,kkids) in sorted(kids.items(), key=lambda x:-x[1][0]):
        if d<a.max_depth and (kt>=a.min_gb*1e9 or (root_total and kt>=a.share*root_total and kt>=0.2e9)):
            node["children"].append(build_tree(sc,k,kt,kap,knw,kkids,d+1,root_total,a))
        elif kt>=0.1e9:
            node["children"].append({"path":k,"gb":round(kt/1e9,2),"category":category(k),"leaf":True})
    return node

def hash_file(p, n=None):
    h=hashlib.blake2b(digest_size=16)
    try:
        with open(p,"rb") as f:
            if n: h.update(f.read(n))
            else:
                for b in iter(lambda:f.read(1<<20),b""): h.update(b)
    except OSError: return None
    return h.hexdigest()

def dupes(sc, jobs=4):
    groups=[]
    candidates=[(size,sorted(ps)) for size,ps in sc.files_for_dupes.items() if len(ps)>=2]
    if not candidates: return groups
    ex=ThreadPoolExecutor(jobs) if jobs>1 else None
    try:
        def hash_many(paths, n=None):
            if ex is not None and len(paths)>=2:
                return list(ex.map(lambda p: hash_file(p,n), paths))
            return [hash_file(p,n) for p in paths]
        partial_items=[(size,p) for size,ps in candidates for p in ps]
        partial_hashes=hash_many([p for _,p in partial_items], 1<<16)
        by_partial={}
        for (size,p),k in zip(partial_items, partial_hashes):
            if k is not None: by_partial.setdefault((size,k),[]).append(p)
        full_items=[(size,p) for (size,_),g in by_partial.items() if len(g)>=2 for p in g]
        if full_items:
            full_hashes=hash_many([p for _,p in full_items])
            by_full={}
            for (size,p),fk in zip(full_items, full_hashes):
                if fk is not None: by_full.setdefault((size,fk),[]).append(p)
            for (size,_),fg in by_full.items():
                if len(fg)>1: groups.append({"size_gb":round(size/1e9,2),"wasted_gb":round(size*(len(fg)-1)/1e9,2),"paths":fg})
    finally:
        if ex is not None: ex.shutdown(wait=True)
    return sorted(groups,key=lambda g:-g["wasted_gb"])

def _top_units(root, dev, sc):
    """Top-level subdirectories eligible to be parallel scan units, chosen with the same filters walk() applies."""
    units = []
    check_accounts = os.path.basename(os.path.normpath(root)).lower() in ACCOUNT_PARENTS
    try: it = os.scandir(root)
    except OSError: return units
    with it:
        for e in it:
            try:
                if e.is_symlink(): continue
                st = e.stat(follow_symlinks=False)
            except OSError: continue
            if sc.has_win_attrs and (st.st_file_attributes & 0x400): continue
            if not stat.S_ISDIR(st.st_mode): continue
            if (st.st_dev and dev and st.st_dev!=dev) or e.path in SYSTEM_SKIP: continue
            if check_accounts and other_user_home(e.path, sc.home): continue
            units.append((e.path, e.name))
    return units

def _walk_parallel(root, dev, a, sc):
    """Single-root parallel walk: root-level files via a top_only walk on sc, each top-level subdirectory via its own
    Scanner in a thread pool, merged back with serial semantics (hardlink union counted once, per-unit stale-artifact
    slice deletion, kids/big/sparse/dupes unioned). Returns the walk() tuple shape, or None to fall back to serial."""
    units = _top_units(root, dev, sc)
    if len(units) < 2: return None
    rt, rap, rnw, _rk, rh, rht, rha = sc.walk(root, dev, 0, "", top_only=True)
    dupes_on = a.dupes
    def worker(unit):
        path, name = unit
        csc = Scanner(a, root); csc.now = sc.now
        sens = dupes_on and _sensitive_part(name)
        t, ap, nw, ck, ch, ct, ca = csc.walk(path, dev, 1, name, sens, name.lower() in ACCOUNT_PARENTS)
        stale = csc.stale
        if name in ARTIFACTS and t>=STALE_MIN_BYTES and is_stale_artifact(path, nw, a.stale_days, csc.now):
            stale = [{"path":path,"gb":round(t/1e9,2),"idle_days":int((csc.now-nw)/86400)}]  # serial deletes the child's slice then appends it; a unit holds only its own subtree's entries, so the slice is the whole list
        return path, csc, (t, ap, nw, ck, ch, ct, ca), stale
    with ThreadPoolExecutor(min(a.jobs, len(units))) as ex:
        results = list(ex.map(worker, units))
    hunion = dict(rh); extra_dupes = sc.hardlink_dupes
    total_reg, app_reg, newest, kids = rt-rht, rap-rha, rnw, {}
    for path, csc, (t, ap, nw, ck, ch, ct, ca), stale in results:
        total_reg += t-ct; app_reg += ap-ca; newest = max(newest, nw)
        kids[path] = (t, ap, nw, ck if t>=sc.min_expand else None)
        for k, v in ch.items():
            if k in hunion: extra_dupes += 1
            else: hunion[k] = v
        extra_dupes += csc.hardlink_dupes
        sc.errors += csc.errors; sc.symlinks += csc.symlinks; sc.other_users |= csc.other_users
        sc.big.update(csc.big); sc.sparse.update(csc.sparse)
        for sz, ps in csc.files_for_dupes.items(): sc.files_for_dupes.setdefault(sz, set()).update(ps)
        sc.stale.extend(stale)
    sc.hardlink_dupes = extra_dupes
    htot = sum(v[0] for v in hunion.values()); happ = sum(v[1] for v in hunion.values())
    if not newest:
        try: newest = os.stat(root).st_mtime
        except OSError: pass
    return total_reg+htot, app_reg+happ, newest, kids

def scan_one(root,a):
    root=os.path.realpath(os.path.expanduser(root))
    if not os.path.isdir(root): return {"root":root,"error":"not a folder or not reachable"}
    if inside_other_user_home(root, os.path.realpath(os.path.expanduser("~"))): return {"root":root,"error":"another user's folder, not scanned"}
    sc=Scanner(a, root); dev=os.stat(root).st_dev
    du=shutil.disk_usage(root)
    t0=time.time()
    walked = _walk_parallel(root, dev, a, sc) if a.jobs>1 else None
    if walked is None: total,app,nw,kids,_,_,_=sc.walk(root,dev,0,"")
    else: total,app,nw,kids = walked
    tree=build_tree(sc,root,total,app,nw,kids,0,total,a)
    res={"root":root,"disk_total_gb":round(du.total/1e9,1),"disk_used_gb":round(du.used/1e9,1),
         "disk_free_gb":round(du.free/1e9,1),"scanned_gb":round(total/1e9,1),
         "unaccounted_gb":round((du.used-total)/1e9,1),
         "note":"unaccounted = other dirs on same volume, permission-denied, snapshots, system-managed (pagefile/hiberfil/APFS/VM), other mounts",
         "seconds":round(time.time()-t0,1),"errors":sc.errors,"symlinks_skipped":sc.symlinks,"other_users_skipped":len(sc.other_users),
         "hardlinks_counted_once":sc.hardlink_dupes,
         "sparse_files":[{"path":p,"apparent_gb":round(x/1e9,2),"alloc_gb":round(y/1e9,2)} for p,(x,y) in list(sc.sparse.items())[:20]],
         "tree":tree,"stale_artifacts":sorted(sc.stale,key=lambda x:-x["gb"])[:200],
         "big_old_files":sorted(sc.big.values(),key=lambda x:-x["gb"])[:100]}
    if a.dupes: res["duplicates"]=dupes(sc, a.jobs)[:100]
    return res

def main():
    p=argparse.ArgumentParser(); p.add_argument("roots",nargs="*")
    p.add_argument("--min-gb",type=float,default=1); p.add_argument("--share",type=float,default=0.05)
    p.add_argument("--max-depth",type=int,default=8); p.add_argument("--stale-days",type=int,default=90)
    p.add_argument("--dupes",action="store_true"); p.add_argument("--dupe-min-mb",type=float,default=50)
    p.add_argument("--big-mb",type=float,default=1000); p.add_argument("--old-days",type=int,default=365)
    p.add_argument("--jobs",type=int,default=4); p.add_argument("--out")
    a=p.parse_args()
    roots=a.roots or [os.path.expanduser("~")]
    if len(roots)==1 or a.jobs<=1:
        results=[scan_one(r,a) for r in roots]
    else:
        with ThreadPoolExecutor(min(a.jobs, len(roots))) as ex: results=list(ex.map(lambda r:scan_one(r,a),roots))
    out={"os":platform.system(),"generated":time.strftime("%Y-%m-%dT%H:%M:%S%z"),"results":results}
    s=json.dumps(out,indent=1)
    if a.out:
        out_dir=os.path.dirname(os.path.abspath(a.out))
        if out_dir: os.makedirs(out_dir, exist_ok=True)
        with open(a.out,"w",encoding="utf-8") as f: f.write(s)
    else: print(s)
if __name__=="__main__": main()
