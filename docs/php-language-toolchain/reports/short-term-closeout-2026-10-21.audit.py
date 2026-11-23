import hashlib,json,subprocess,tarfile,zipfile
from pathlib import Path
from datetime import datetime,timezone
repo=Path('/var/www/node/php-companion')
root=Path('/var/www/node/php-companion-chain-signature-20261020/artifacts/php-companion-delivery-cb14ce44')
sha=lambda b:hashlib.sha256(b).hexdigest()
candidate=json.loads((root/'candidate.json').read_text()); commit=candidate['source']['commit']
assert commit=='cb14ce44287f2d8092ef57240a670d38293dfcfc'
checks=[]
for line in (root/'SHA256SUMS').read_text().splitlines():
 digest,name=line.split('  ',1); path=(root/name).resolve(); assert path.is_relative_to(root)
 assert sha(path.read_bytes())==digest,name
 checks.append(name)
assert len(checks)==len(set(checks))==447
sources=json.loads((root/'source-files.json').read_text())
git={}
for record in subprocess.check_output(['git','ls-tree','-rz',commit],cwd=repo).split(b'\0'):
 if not record:continue
 metadata,name=record.split(b'\t',1); mode,kind,blob=metadata.split(); assert kind==b'blob'
 git[name.decode()]=blob.decode()
assert len(sources)==len(git)==3728
assert {x['path'] for x in sources}==set(git)
with tarfile.open(root/'php-companion-cb14ce44-source.tar.gz') as tar:
 members={m.name.split('/',1)[1]:m for m in tar.getmembers() if '/' in m.name and not m.isdir()}
 assert set(members)==set(git)
 for entry in sources:
  member=members[entry['path']]
  content=member.linkname.encode() if member.issym() else tar.extractfile(member).read()
  assert sha(content)==entry['sha256'],entry['path']
  blob=hashlib.sha1(b'blob '+str(len(content)).encode()+b'\0'+content).hexdigest()
  assert blob==entry['gitBlob']==git[entry['path']],entry['path']
packages=[]; internal=0
for artifact in candidate['artifacts']:
 local=root/artifact['file']; assert sha(local.read_bytes())==artifact['sha256']; assert local.stat().st_size==artifact['bytes']
 matches=list((root/'ci-vsix').rglob(artifact['file'])); assert len(matches)==1
 with zipfile.ZipFile(local) as z, zipfile.ZipFile(matches[0]) as ci:
  assert set(z.namelist())==set(ci.namelist())
  for name in z.namelist(): assert z.read(name)==ci.read(name)
  internal+=len(z.namelist())
  manifest=json.loads(z.read('extension/package.json'))
  assert manifest['version']==artifact['version']
  assert manifest['publisher']+'.'+manifest['name']==artifact['id']
  product=sha(z.read('extension/dist/language-server.js')) if artifact['role']=='core' else None
 packages.append({**artifact,'absolutePath':str(local),'coreBundleSHA256':product})
assert internal==45
# Preserve original inventory independently of naming patterns.
matrixInventory=[{'path':str(p.relative_to(root)), 'sha256':sha(p.read_bytes())} for p in sorted((root/'matrix-artifacts').rglob('*')) if p.is_file()]
rawMatrix=[x for x in matrixInventory if Path(x['path']).name not in ('state.json', 'matrix-lifecycle-experimental.json', 'matrix-lifecycle-progressive.json', 'matrix-lifecycle-onDemand.json')]
assert len(matrixInventory)==423 and len(rawMatrix)==405
tested=json.loads((root/'evidence/tested-external-extension-versions.json').read_text())
old={x['id'].lower():x['version'] for x in candidate['supportedExtensions']}; current={x['id'].lower():x['version'] for x in tested}
differences=[{'id':k,'legacyManifest':old.get(k),'testedVersion':current.get(k)} for k in sorted(set(old)|set(current)) if old.get(k)!=current.get(k)]
ci=[]
for run in ('39386579282','39386579197'):
 result=json.loads(subprocess.check_output(['gh','run','view',run,'--json','status,conclusion,headSha,url'],cwd=repo)); assert result['headSha']==commit and result['status']=='completed' and result['conclusion']=='success'; ci.append(result)
remote=subprocess.check_output(['git','ls-remote','origin','refs/heads/work/stable-chain-signature-20261020'],cwd=repo).decode().split()[0]; assert remote==commit
installed=Path('/home/jason/.vscode-server/extensions/sohophp.php-companion-0.4.13/dist/language-server.js')
report={'verifiedAtUTC':datetime.now(timezone.utc).isoformat(),'candidateCommit':commit,'candidateBranch':candidate['source']['branch'],'channel':'alpha','deliveryPath':str(root),'sourceAndPackagesVerified':True,'deliveryFilesVerified':len(checks),'sourceEntriesVerifiedAgainstGitAndArchive':len(sources),'ciPackageEntriesByteIdentical':internal,'sha256sumsSHA256':sha((root/'SHA256SUMS').read_bytes()),'packages':packages,'candidateCI':ci,'testedExternalExtensions':tested,'legacyManifestDifferences':differences,'externalVersionAuthority':'evidence/tested-external-extension-versions.json; original candidate.json is unchanged','matrixFilesVerified':len(matrixInventory),'matrixRawFilesVerified':len(rawMatrix),'matrixInventory':matrixInventory,'existingInstalledCoreSHA256':sha(installed.read_bytes()) if installed.exists() else None,'installedPathDoesNotProveLoadedBuild':True,'dailyProfileModified':False,'realWslAcceptance':'not_executed','twoHourRealUse':'not_executed','humanWindowDecision':'User explicitly requested pending-human closeout for this round','performanceRerun':False,'fullStableAcceptancePassed':False}
out=repo/'docs/php-language-toolchain/reports/short-term-closeout-2026-10-21.json'; out.write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n')
print(json.dumps({k:v for k,v in report.items() if k not in ('matrixInventory','packages','testedExternalExtensions')},ensure_ascii=False,indent=2))
