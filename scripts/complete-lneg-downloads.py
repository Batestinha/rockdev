#!/usr/bin/env python3
"""Complete LNEG's ordinary statistics/terms flow using supplied operator details.

The profile is a private JSON file with Name, Place, County, Objective and
AcceptConditions=true. No identity, location or terms acceptance is invented.
Cookies and anti-forgery fields stay in memory. Original bytes are retained.
"""
import argparse
import datetime
import hashlib
from html.parser import HTMLParser
import http.cookiejar
import importlib.util
import json
import os
import time
import tempfile
from pathlib import Path
import urllib.parse
import urllib.request
import zipfile


class Form(HTMLParser):
    def __init__(self):
        super().__init__(); self.action=None; self.modal=None; self.hidden=[]; self.choices={}; self.select=None; self.text=[]
    def handle_starttag(self,tag,attrs):
        a=dict(attrs)
        if a.get('id')=='modal-registerUser': self.modal=a.get('data-url')
        if tag=='form': self.action=a.get('action')
        if tag=='input' and a.get('type')=='hidden': self.hidden.append((a.get('name',''),a.get('value','')))
        if tag=='select': self.select=a.get('name'); self.choices[self.select]=[]
        if tag=='option' and self.select: self.choices[self.select].append(a.get('value',''))
    def handle_endtag(self,tag):
        if tag=='select': self.select=None
    def handle_data(self,data):
        if data.strip(): self.text.append(data.strip())


def official(url):
    p=urllib.parse.urlsplit(url)
    if p.scheme!='https' or p.hostname not in ('geoportal.lneg.pt','www.lneg.pt') or p.username or p.port not in (None,443):
        raise ValueError('Download escaped the official LNEG origin')
    return url


class Redirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,req,fp,code,msg,headers,newurl):
        return super().redirect_request(req,fp,code,msg,headers,official(newurl))


def profile_fields(profile,form):
    keys={'Name','Place','County','Objective','AcceptConditions'}
    if set(profile)!=keys or profile['AcceptConditions'] is not True or not isinstance(profile['Name'],str) or not 1<=len(profile['Name'].strip())<=200:
        raise ValueError('Supply actual operator details and explicit terms acceptance in the private profile')
    for name in ['Place','Objective']:
        if not profile[name] or profile[name] not in form.choices.get(name,[]):raise ValueError('Choose an option present in the official form: '+name)
    if profile['Place']=='Portugal' and (not profile['County'] or profile['County'] not in form.choices.get('County',[])):
        raise ValueError('The official form requires the actual municipality for Portugal')
    return [(k,v) for k,v in form.hidden if k not in keys]+[(k,str(v)) for k,v in profile.items() if k!='AcceptConditions']+[('AcceptConditions','true')]


def requested_kind(url,code):
    parameters=urllib.parse.parse_qs(urllib.parse.urlsplit(url).query)
    filename=next((values[0].lower() for key,values in parameters.items() if key.lower()=='filename'),'')
    stem=code.lower()
    return {stem+'map.pdf':'PDF',stem+'.zip':'ZIP',stem+'news.pdf':'NOTES'}.get(filename)


def unpack_originals(path,directory,receipt):
    originals=[]
    with zipfile.ZipFile(path) as archive:
        files=archive.infolist()
        if len(files)>200 or sum(f.file_size for f in files)>2*1024**3:raise ValueError('Carta archive exceeds extraction limits')
        for item in files:
            relative=Path(item.filename)
            if relative.is_absolute() or '..' in relative.parts or (item.external_attr>>16)&0o170000==0o120000:
                raise ValueError('Carta archive contains unsafe paths')
            suffix=relative.suffix.lower()
            # ArcGIS JGWX is an approximate affine derived from control points.
            # Retain its distinct kind so a later profile must bind its CRS and
            # measured alignment rather than treating it as a PT-TM06 JGW.
            kind={'.jpg':'JPG','.jpeg':'JPG','.jgw':'JGW','.jgwx':'JGWX','.xml':'METADATA','.pdf':'NOTES'}.get(suffix)
            if not kind or item.is_dir():continue
            if item.file_size<=0 or item.file_size>1024**3:raise ValueError('Carta member exceeds its byte bound')
            temporary=None
            try:
                digest=hashlib.sha256();size=0
                with archive.open(item) as source,tempfile.NamedTemporaryFile(dir=directory,prefix='.carta-member-',delete=False) as output:
                    temporary=Path(output.name)
                    while chunk:=source.read(1024**2):
                        size+=len(chunk)
                        if size>item.file_size:raise ValueError('Carta member exceeds its declared size')
                        digest.update(chunk);output.write(chunk)
                if size!=item.file_size:raise ValueError('Carta member is incomplete')
                sha=digest.hexdigest();name='original-'+sha+relative.suffix.lower();target=directory/name
                if target.is_symlink():raise ValueError('Retained carta member is not a regular file')
                if target.exists():
                    retained=hashlib.sha256()
                    with target.open('rb') as source:
                        while chunk:=source.read(1024**2):retained.update(chunk)
                    if retained.hexdigest()!=sha:raise ValueError('Retained carta member changed')
                else:os.replace(temporary,target)
            finally:
                if temporary:temporary.unlink(missing_ok=True)
            originals.append({**receipt,'kind':kind,'file':name,'sha256':sha,'byteSize':size,
                'url':receipt['url']+'#'+urllib.parse.quote(item.filename),'archiveSha256':receipt['sha256'],
                'mediaType':('application/xml' if suffix=='.xml' else 'text/plain') if kind=='METADATA' else
                    {'JPG':'image/jpeg','JGW':'text/plain','JGWX':'text/plain','NOTES':'application/pdf'}[kind]})
    if not any(o['kind']=='JPG' for o in originals) or not any(o['kind'] in ('JGW','JGWX') for o in originals):
        raise ValueError('Official ZIP does not contain the expected JPG and world file; retain and diagnose it before spatial use')
    return originals


def complete(root,profile,codes):
    spec=importlib.util.spec_from_file_location('acquire',Path(__file__).with_name('acquire-lneg-cartas.py'))
    acquire=importlib.util.module_from_spec(spec);spec.loader.exec_module(acquire)
    opener=urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()),Redirect())
    def read(url,limit=4*1024**2,data=None):
        request=urllib.request.Request(official(url),data=data,headers={'User-Agent':'RockDev-local-cartas/1','X-Requested-With':'XMLHttpRequest'})
        with opener.open(request,timeout=60) as response:
            official(response.url)
            if int(response.headers.get('Content-Length','0'))>limit:raise ValueError('Official download exceeds byte bound')
            body=response.read(limit+1)
            if len(body)>limit:raise ValueError('Official download exceeds byte bound')
            return body,response.headers.get('Content-Type','').split(';')[0]
    def download(url,path,maximum,kind):
        temporary=path.with_suffix(path.suffix+'.partial');size=0;digest=hashlib.sha256();started=time.monotonic()
        request=urllib.request.Request(official(url),headers={'User-Agent':'RockDev-local-cartas/1'})
        with opener.open(request,timeout=60) as response,temporary.open('wb') as output:
            official(response.url)
            if int(response.headers.get('Content-Length','0'))>maximum:raise ValueError('Official original exceeds byte bound')
            while chunk:=response.read(1024**2):
                if size==0 and not chunk.startswith(b'PK\x03\x04' if kind=='ZIP' else b'%PDF-'):raise ValueError('Official download returned a form instead of original bytes')
                size+=len(chunk)
                if size>maximum or time.monotonic()-started>600:raise ValueError('Official original exceeded its download budget')
                digest.update(chunk);output.write(chunk)
            media_type=response.headers.get('Content-Type','').split(';')[0]
        if size==0:raise ValueError('Empty official original')
        value=digest.hexdigest()
        if path.exists():
            if acquire.hash_file(path)!=value:raise ValueError('Downloaded original differs from retained bytes')
            temporary.unlink()
        else:os.replace(temporary,path)
        return {'kind':kind,'file':path.name,'url':url,'sha256':value,'byteSize':size,'mediaType':media_type,
            'acquiredAt':datetime.datetime.now(datetime.timezone.utc).isoformat(),'attribution':'LNEG — Laboratório Nacional de Energia e Geologia, I.P.'}
    authenticated=False
    for manifest_path in sorted(root.glob('*/acquisition.json')):
        source=json.loads(manifest_path.read_bytes());directory=manifest_path.parent
        if source['status']=='UNPUBLISHED' or codes and source['code'] not in codes:continue
        if not authenticated:
            page,_=read(source['sourcePage']);portal=Form();portal.feed(page.decode('utf-8-sig'))
            if not portal.modal:raise ValueError('Official registration form link is missing')
            form_url=official(urllib.parse.urljoin(source['sourcePage'],portal.modal))
            body,_=read(form_url);form=Form();form.feed(body.decode('utf-8-sig'))
            if not form.action:raise ValueError('Official registration action is missing')
            terms='\n'.join(form.text).encode();terms_path=directory/('download-terms-'+hashlib.sha256(terms).hexdigest()+'.txt');terms_path.write_bytes(terms)
            fields=profile_fields(profile,form)
            result,_=read(urllib.parse.urljoin(form_url,form.action),data=urllib.parse.urlencode(fields).encode())
            answer=Form();answer.feed(result.decode('utf-8-sig'))
            if not any(k=='IsValid' and v.lower()=='true' for k,v in answer.hidden):raise ValueError('LNEG did not accept the supplied form')
            authenticated=True
            terms_receipt={'kind':'TERMS','file':terms_path.name,'url':source['sourcePage'],'sha256':hashlib.sha256(terms).hexdigest(),
                'byteSize':len(terms),'mediaType':'text/plain','acquiredAt':datetime.datetime.now(datetime.timezone.utc).isoformat(),
                'attribution':'LNEG — download terms supplied by the official registration form'}
        else:
            # Each sheet retains the same accepted terms as an independently hashed original.
            (directory/terms_receipt['file']).write_bytes(terms)
        if not any(o['kind']=='TERMS' for o in source['originals']):source['originals'].append(terms_receipt)
        for request_url in source.get('downloadRequests',[]):
            kind=requested_kind(request_url,source['code'])
            if not kind or any(o['kind']==kind for o in source['originals']):continue
            authorization,_=read(request_url);binding=json.loads(authorization)
            if not isinstance(binding.get('url'),str):raise ValueError('Official download did not supply its file URL')
            url=official(urllib.parse.urljoin(request_url,binding['url']))
            # Sheet links call downloads.download(this, true): Files resolves a
            # second JSON response before the browser opens the original bytes.
            if urllib.parse.urlsplit(url).path.lower().endswith('/downloadsurface/files'):
                resolution=url+('&' if urllib.parse.urlsplit(url).query else '?')+'isDownloadList=true'
                resolved,_=read(resolution);binding=json.loads(resolved)
                if not isinstance(binding.get('url'),str):raise ValueError('Official file resolution did not supply its original URL')
                url=official(urllib.parse.urljoin(resolution,binding['url']))
            name={'ZIP':'georeferenced.zip','PDF':'map.pdf','NOTES':'explanatory-notes.pdf'}[kind];path=directory/name
            receipt=download(url,path,2*1024**3 if kind=='ZIP' else 96*1024**2,kind)
            source['originals'].append(receipt)
            if kind=='ZIP':source['originals'].extend(unpack_originals(path,directory,receipt))
            acquire.atomic(manifest_path,source)
        affine=any(o['kind']=='JGW' for o in source['originals'])
        approximate=any(o['kind']=='JGWX' or o['file'].endswith('.jgwx') for o in source['originals'])
        source['spatialStatus']='RETAINED_AWAITING_ALIGNMENT_REVIEW' if affine else 'RETAINED_REQUIRES_WORLD_FILE_REVIEW' if approximate else 'AWAITING_GEOREFERENCED_ORIGINAL'
        if affine or approximate:
            source['diagnostics']=[d for d in source.get('diagnostics',[]) if d!='Georeferenced ZIP and explanatory notes require the ordinary LNEG download form']
            diagnostic=('Official JPG/JGW originals retained; alignment, classification and contacts await independent review' if affine else
                'Original JPG/JGWX and auxiliary metadata retained; JGWX is approximate and requires georeferencing review before spatial use')
            if diagnostic not in source['diagnostics']:source['diagnostics'].append(diagnostic)
        acquire.atomic(manifest_path,source);print(json.dumps({'code':source['code'],'spatialStatus':source['spatialStatus']}),flush=True)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--root',type=Path,required=True)
    parser.add_argument('--profile',type=Path,required=True);parser.add_argument('--sheets',nargs='*',default=[])
    args=parser.parse_args()
    if args.profile.is_symlink() or args.profile.stat().st_size>4096:raise ValueError('Private download profile must be a bounded regular file')
    complete(args.root,json.loads(args.profile.read_bytes()),set(args.sheets))
