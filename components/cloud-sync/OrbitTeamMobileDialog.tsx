import { useRef, useState } from 'react';
import type { OrbitTeam, OrbitTeamCommand, OrbitTeamDetails, OrbitTeamMobileGrant, OrbitTeamResponse } from '../../domain/orbitTeams';
import { Button } from '../ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog';
import { Input } from '../ui/input';

export function OrbitTeamMobileDialog({ team, details, busy, error, onClose, command, perform }: {
  team: OrbitTeam; details: OrbitTeamDetails; busy: boolean; error: string; onClose: () => void;
  command: <T extends OrbitTeamCommand>(x: T) => Promise<OrbitTeamResponse<T>>;
  perform: (task: () => Promise<void>) => Promise<boolean>;
}) {
  const members = details.members.filter(m => !m.pending);
  const [recipient, setRecipient] = useState('');
  const [grantId, setGrantId] = useState('');
  const [grants, setGrants] = useState<OrbitTeamMobileGrant[]>();
  const [revoke, setRevoke] = useState<string>();
  const [result, setResult] = useState('');
  const [receipt, setReceipt] = useState('');
  const pairing = useRef<HTMLInputElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const active = (grants ?? []).filter(g => g.revokedAtMs == null && g.expiresAtMs > Date.now());
  const chosen = active.find(g => g.grantId === grantId);
  const load = async () => { setGrants((await command({ kind: 'mobileList', teamId: team.id })).grants); };
  const publish = () => {
    const proof = pairing.current?.value.trim() ?? '';
    if (pairing.current) pairing.current.value = '';
    if (!form.current || !proof || (!chosen && !recipient)) return;
    const values = new FormData(form.current);
    const fingerprints = Object.fromEntries(details.hosts.flatMap(host => {
      const v = values.get('fingerprint:' + host.id);
      return typeof v === 'string' && v.trim() ? [[host.id, v.trim()]] : [];
    }));
    setReceipt('');
    if (!Object.keys(fingerprints).length) { setResult('至少填写一台主机的已核验指纹。'); return; }
    setResult('');
    void perform(async () => {
      const reply = await command({ kind: 'mobilePublish', teamId: team.id, baseVersion: details.version,
        recipientUserId: chosen?.recipientUserId ?? recipient, grantId: chosen?.grantId, pairing: proof, fingerprints });
      setReceipt(JSON.stringify(reply.grant));
      setResult('已加密发布 ' + reply.publishedCount + ' 台主机。');
    });
  };
  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}>
    <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl">
      <DialogHeader><DialogTitle>安卓团队主机（只读）</DialogTitle>
        <DialogDescription>仅加密发布名称、地址、端口和已核验指纹。密码和密钥不会发布。</DialogDescription></DialogHeader>
      {(error || result) && <p role={error ? 'alert' : 'status'}>{error || result}</p>}
      {receipt && <div className="rounded border p-2"><p>把下方授权回执填回同一台手机：</p><code className="break-all">{receipt}</code></div>}
      <section className="space-y-2">
        <Button variant="outline" type="button" disabled={busy} onClick={() => void perform(load)}>查看设备授权</Button>
        {grants && !active.length && <p>没有有效设备授权。</p>}
        {active.map(g => <div key={g.grantId} className="flex flex-wrap items-center gap-2">
          <span className="mr-auto text-xs">{members.find(m => m.userId === g.recipientUserId)?.email ?? g.recipientUserId} · {g.deviceKeyId.slice(0,10)} · {new Date(g.expiresAtMs).toLocaleString()}</span>
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setGrantId(g.grantId)}>更新</Button>
          {revoke === g.grantId ? <>
            <Button type="button" size="sm" variant="destructive" disabled={busy} onClick={() => void perform(async () => {
              await command({kind:'mobileRevoke',teamId:team.id,grantId:g.grantId});
              setRevoke(undefined); setReceipt(''); if (grantId === g.grantId) setGrantId('');
              setGrants(old => old?.filter(x=>x.grantId!==g.grantId));
            })}>确认撤销</Button><Button type="button" size="sm" variant="ghost" onClick={() => setRevoke(undefined)}>取消</Button>
          </> : <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setRevoke(g.grantId)}>撤销</Button>}
        </div>)}
      </section>
      {!details.rotationRequired && <form ref={form} className="space-y-3" onSubmit={e => { e.preventDefault(); if (!busy) publish(); }}>
        {chosen ? <Button type="button" variant="outline" disabled={busy} onClick={() => setGrantId('')}>改为配对新设备</Button> :
          <label className="block">接收成员（授权有效期 24 小时）<select className="w-full rounded border bg-background p-2" value={recipient} disabled={busy} required onChange={e => setRecipient(e.target.value)}>
            <option value="">请选择</option>{members.map(m => <option key={m.userId} value={m.userId}>{m.email}</option>)}</select></label>}
        <label className="block">手机提供的配对数据<Input type="password" ref={pairing} maxLength={1024} autoComplete="off" spellCheck={false} required disabled={busy} /></label>
        <p className="text-xs text-muted-foreground">只填从可信渠道核验过的 SSH SHA256 指纹。留空的主机不会发布。</p>
        {details.hosts.filter(h=>!h.protocol || h.protocol === 'ssh').map(host => <label key={host.id} className="block break-all">
          {host.label} · {host.address}:{host.port}<Input name={'fingerprint:'+host.id} placeholder="SHA256:…" autoComplete="off" spellCheck={false} disabled={busy} maxLength={50} />
        </label>)}
        <DialogFooter><Button type="submit" disabled={busy}>加密发布</Button></DialogFooter>
      </form>}
    </DialogContent>
  </Dialog>;
}
