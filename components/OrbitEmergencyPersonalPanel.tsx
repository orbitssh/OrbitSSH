import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { encryptEmergencyHostSnapshot, projectEmergencyHostSnapshot, type EmergencyHostCandidate, type EmergencyHostSnapshotEnvelope } from '../domain/orbitEmergencyHostSnapshot';
import { netcattyBridge } from '../infrastructure/services/netcattyBridge';

export type PersonalEmergencyDevice = { id: string; label: string; pending: boolean; expiresAt: number };
export type PersonalEmergencyCommand =
    | { kind: 'status' | 'devices' }
    | { kind: 'publish'; etag: string | null; envelope: EmergencyHostSnapshotEnvelope }
    | { kind: 'remove'; etag: string }
    | { kind: 'pair'; label: string; challenge: string }
    | { kind: 'revoke'; id: string };
export type PersonalEmergencyResult = { etag: string | null } | { devices: PersonalEmergencyDevice[] } | { ok: true }
    | { id: string; code: string; expiresAt: number };

const button = 'rounded-md border bg-background px-3 py-2 text-sm hover:bg-accent disabled:opacity-50';
const field = 'block w-full rounded-md border bg-background px-3 py-2';
const time = (ms: number) => new Date(ms).toLocaleString();
const challengeFormat = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const labelFormat = /^[A-Za-z0-9 ._()-]{1,64}$/;
const secretFormat = /^[A-Za-z0-9_-]{32}$/;
const newSecret = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(24)))).replace(/\+/g, '-').replace(/\//g, '_');

export function OrbitEmergencyPersonalPanel({ token, candidates }: { token?: string; candidates?: readonly EmergencyHostCandidate[] }) {
    const bridge = netcattyBridge.get();
    const session = useRef({ token, epoch: 0 });
    if (session.current.token !== token) session.current = { token, epoch: session.current.epoch + 1 };
    const { epoch } = session.current;
    const [allowedEpoch, setAllowedEpoch] = useState<number | null>(null);
    useEffect(() => {
        let alive = true;
        let request = 0;
        const check = () => {
            const version = ++request;
            setAllowedEpoch(null);
            if (token) void bridge?.orbitEmergencyEnabled?.().then(ok => {
                if (alive && request === version && ok) setAllowedEpoch(epoch);
            }).catch(() => {});
        };
        check();
        const unsubscribe = bridge?.onAppLockRuntimeStateChanged?.(check);
        return () => { alive = false; unsubscribe?.(); };
    }, [bridge, token, epoch]);
    if (!token || !candidates || allowedEpoch !== epoch) return null;
    return <PersonalInner key={epoch} token={token} candidates={candidates} />;
}

function PersonalInner({ token, candidates }: { token: string; candidates: readonly EmergencyHostCandidate[] }) {
    const [open, setOpen] = useState(false);
    const [etag, setEtag] = useState<string | null>();
    const [selected, setSelected] = useState<Set<string>>(new Set());
    const [devices, setDevices] = useState<PersonalEmergencyDevice[]>();
    const [issued, setIssued] = useState<{ code: string; expiresAt: number }>();
    const [generated, setGenerated] = useState('');
    const [label, setLabel] = useState('');
    const [challenge, setChallenge] = useState('');
    const [message, setMessage] = useState('');
    const [busy, setBusy] = useState(false);
    const [confirm, setConfirm] = useState<null | { label: string; command: PersonalEmergencyCommand }>(null);
    const pass = useRef<HTMLInputElement>(null);
    const generation = useRef(0);
    const running = useRef(false);
    const clearRun = () => {
        ++generation.current;
        if (running.current) void netcattyBridge.get()?.orbitEmergencyCancel?.().catch(() => {});
        running.current = false;
    };
    useLayoutEffect(() => () => { clearRun(); }, []);
    useLayoutEffect(() => { clearRun(); setBusy(false); setConfirm(null); }, [candidates]);
    useEffect(() => {
        if (!issued) return;
        const id = window.setTimeout(() => setIssued(undefined), Math.max(0, issued.expiresAt - Date.now()));
        return () => window.clearTimeout(id);
    }, [issued]);
    const rows = useMemo(() => candidates.flatMap(candidate => {
        try { return [{ candidate, host: projectEmergencyHostSnapshot([candidate]).hosts[0] }]; }
        catch { return []; }
    }), [candidates]);
    const chosen = rows.filter(row => selected.has(row.host.id));
    const close = () => {
        clearRun(); setOpen(false); setBusy(false); setConfirm(null); setIssued(undefined); setDevices(undefined);
        setEtag(undefined); setGenerated(''); setSelected(new Set()); setLabel(''); setChallenge(''); setMessage('');
    };
    const invoke = async (work: (send: (command: PersonalEmergencyCommand) => Promise<PersonalEmergencyResult | undefined>) => Promise<void>) => {
        if (running.current) return;
        const version = generation.current;
        const request = netcattyBridge.get()?.orbitEmergencyPersonal;
        if (!request) return;
        running.current = true; setBusy(true); setMessage('');
        try {
            await work(async command => {
                if (version !== generation.current) return undefined;
                const result = await request(token, command);
                return version === generation.current ? result : undefined;
            });
        } catch (error) {
            if (version === generation.current) {
                const raw = error instanceof Error ? error.message : '';
                setMessage(raw.includes('ORBIT_EMERGENCY_MFA') ? '请重新登录并完成二次验证。'
                    : raw.includes('ORBIT_EMERGENCY_CONFLICT') ? '发布状态已变化，请重新读取后再试。'
                    : '操作未获确认，请先重新读取状态。');
                setEtag(undefined); setDevices(undefined);
            }
        } finally { if (version === generation.current) { running.current = false; setBusy(false); } }
    };
    const act = (command: PersonalEmergencyCommand) => void invoke(async send => {
        const result = await send(command);
        if (!result) return;
        if ('etag' in result) {
            setEtag(result.etag);
            setMessage(result.etag ? '已有应急发布。' : '尚未发布。');
        } else if ('devices' in result) setDevices(result.devices);
        else if ('code' in result) { setIssued(result); setChallenge(''); setLabel(''); setDevices(undefined); }
        else if (command.kind === 'remove') { setEtag(null); setDevices([]); setIssued(undefined); setMessage('已移除发布并撤销全部授权。'); }
        else if (command.kind === 'revoke') {
            setDevices(old => old?.filter(item => item.id !== command.id)); setIssued(undefined); setMessage('已撤销设备。');
        }
    });
    const publish = () => {
        const secret = pass.current?.value ?? '';
        if (pass.current) pass.current.value = '';
        if (etag === undefined || !chosen.length || chosen.length > 250 || !secretFormat.test(secret) ||
            (etag === null && (!generated || generated !== secret)) || (generated && generated !== secret)) {
            setMessage('请先读取发布状态、选择主机并输入正确的应急恢复口令。'); return;
        }
        setGenerated('');
        void invoke(async send => {
            const envelope = await encryptEmergencyHostSnapshot({ scope: 'personal-primary-unlocked',
                candidates: chosen.map(x => x.candidate), passphrase: secret });
            const result = await send({ kind: 'publish', etag, envelope });
            if (result && 'etag' in result) { setEtag(result.etag); setMessage(`已发布 ${chosen.length} 台个人主机。`); }
        });
    };
    return <section className="space-y-3 rounded-lg border p-4">
        <h3 className="font-medium">安卓应急同步 · 个人主机</h3>
        <p className="text-sm text-muted-foreground">只发布选中的直连 SSH 主机；不会同步密钥、密码或修改完整备份。</p>
        {!open ? <button className={button} onClick={() => setOpen(true)}>管理应急同步</button> : <>
            <div className="flex flex-wrap gap-2">
                <button className={button} disabled={busy} onClick={() => act({ kind: 'status' })}>读取发布状态</button>
                <button className={button} disabled={busy} onClick={() => act({ kind: 'devices' })}>读设备列表</button>
                <button className={button} onClick={close}>关闭</button>
            </div>
            <p role="status">{busy ? '处理中…' : message}</p>
            <fieldset disabled={busy || confirm !== null} className="space-y-2">
                <legend>选择直连主机（{chosen.length}/250）</legend>
                {rows.length !== candidates.length && <p className="text-xs text-muted-foreground">不符合直连要求的记录已排除。</p>}
                <div className="max-h-48 overflow-auto">
                    {rows.map(({host}) => <label className="block py-1" key={host.id}><input type="checkbox" checked={selected.has(host.id)} onChange={e => {
                        const checked = e.target.checked;
                        setSelected(old => { const next = new Set(old); if (checked) next.add(host.id); else next.delete(host.id); return next; });
                    }} /> {host.label} · {host.username}@{host.hostname}:{host.port}</label>)}
                </div>
                <button className={button} onClick={() => setGenerated(newSecret())}>生成独立恢复口令</button>
                {generated && <p className="break-all">先安全保存，手机需要输入：<code>{generated}</code></p>}
                <label>应急恢复口令<input className={field} ref={pass} type="password" autoComplete="new-password" spellCheck={false} maxLength={32} /></label>
                <button className={button} onClick={publish} disabled={etag === undefined || !chosen.length}>{etag ? '替换发布' : '发布应急主机'}</button>
            </fieldset>
            {etag && <fieldset disabled={busy || confirm !== null} className="space-y-2">
                <legend>安卓设备配对</legend>
                <label>设备别名（英文或数字）<input className={field} value={label} maxLength={64} onChange={e => setLabel(e.target.value)} /></label>
                <label>安卓显示的公开挑战码<input className={field} value={challenge} autoComplete="off" maxLength={43} onChange={e => setChallenge(e.target.value)} /></label>
                <div className="flex gap-2">
                    <button className={button} disabled={!labelFormat.test(label.trim()) || !challengeFormat.test(challenge.trim())} onClick={() => setConfirm({
                        label: '确认你刚在该安卓设备上发起配对？', command: { kind: 'pair', label: label.trim(), challenge: challenge.trim() },
                    })}>配对此设备</button>
                    <button className={button} onClick={() => setConfirm({ label: '移除发布及全部设备授权？本机主机和完整备份不受影响。', command: { kind: 'remove', etag } })}>删除发布</button>
                </div>
            </fieldset>}
            {issued && <div className="break-all">在原安卓设备输入一次性配对码（{time(issued.expiresAt)} 到期）：<code>{issued.code}</code> <button className={button} onClick={() => setIssued(undefined)}>隐藏</button></div>}
            {devices?.map(d => <div className="flex justify-between gap-2" key={d.id}><span>{d.label} · {d.pending ? '待配对' : '已配对'} · {time(d.expiresAt)}</span>
                <button className={button} disabled={busy || confirm !== null} onClick={() => setConfirm({ label: `撤销设备 ${d.label} 的读取权限？`, command: {kind:'revoke',id:d.id} })}>撤销</button></div>)}
            {confirm && <div role="group" aria-label="确认操作"><p>{confirm.label}</p>
                <button className={button} onClick={() => setConfirm(null)}>取消</button>
                <button className={button} onClick={() => { act(confirm.command); setConfirm(null); }}>确认</button></div>}
        </>}
    </section>;
}
