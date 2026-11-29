import React, { useEffect, useState } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { Platform, View, Text, Pressable, TextInput } from 'react-native';
import { Screen, Card, H2, Sub, Input, Btn, Divider, Body, Check, Segmented, Empty } from '../ui/kit';
import { S, C, getThemePref, setThemePref, ThemePref } from '../ui/theme';
import { useTable, useOnlineView, useIsWorker } from '../lib/hooks';
import { updateRow, callRpc, getCurrentUserId, softDeleteRow, insertRow, fetchView } from '../lib/repo';
import { syncNow } from '../lib/sync';
import { supabase } from '../lib/supabase';
import { parseAmount, hd } from '../lib/format';
import { AppSettings, Profile, ExpenseCategory, ShareChangeRequest, ItemCode, ITEM_GROUP_LABEL } from '../lib/types';
import { notify, confirmDialog } from '../lib/dialogs';
import { PercentSlider } from '../components/PercentSlider';
import { PartnerAccountCard } from '../components/PartnerAccountCard';
import { WebPushRow } from '../components/WebPushRow';

function RateInput({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return <Input label={label} value={value} onChangeText={onChange} keyboardType="numeric" placeholder="0" />;
}

/** Összecsukható szakasz: fejléc ikonnal, címmel és rövid összegzéssel; egyszerre egy van nyitva. */
function Section({ icon, title, summary, open, onToggle, children }: {
  icon: string; title: string; summary?: string; open: boolean; onToggle: () => void; children: React.ReactNode;
}) {
  return (
    <Card style={{ paddingVertical: S.sm, gap: S.sm, borderColor: open ? C.primary : C.border }}>
      <Pressable onPress={onToggle} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: S.sm, minHeight: 36, opacity: pressed ? 0.7 : 1 })}>
        <Text style={{ fontSize: 20 }}>{icon}</Text>
        <Text style={{ fontWeight: '800', fontSize: 15, color: C.text }}>{title}</Text>
        <Text style={{ flex: 1, textAlign: 'right', color: C.sub, fontSize: 13 }} numberOfLines={1}>{open ? '' : (summary ?? '')}</Text>
        <Text style={{ color: C.sub, fontSize: 16 }}>{open ? '▾' : '▸'}</Text>
      </Pressable>
      {open ? children : null}
    </Card>
  );
}

/** Kis, jobbra igazított szám-mező a díjtáblázat celláihoz. */
function Cell({ value, onChange, placeholder = '0', text = false }: { value: string; onChange: (v: string) => void; placeholder?: string; text?: boolean }) {
  return (
    <TextInput value={value} onChangeText={onChange} keyboardType={text ? 'default' : 'numeric'} placeholder={placeholder} placeholderTextColor={C.sub}
      style={{ flex: 1, minWidth: 0, borderWidth: 1, borderColor: C.border, borderRadius: 8, paddingVertical: 7, paddingHorizontal: 8,
        fontSize: 14, color: C.text, backgroundColor: C.bg, textAlign: text ? 'left' : 'right' }} />
  );
}

function SettingsInner() {
  const settings = useTable<AppSettings>('app_settings')[0];
  const profiles = useTable<Profile>('profiles');
  const categories = useTable<ExpenseCategory>('expense_categories');
  // cikktörzs-kódok (új feladat legördülője): lista, szerkesztés, törlés, felvétel
  const itemCodes = useTable<ItemCode>('item_codes').sort((a, b) => a.position - b.position || a.code.localeCompare(b.code));
  const [icEdit, setIcEdit] = useState<{ id: string; code: string; name: string; group: ItemCode['group'] } | null>(null);
  const [icNew, setIcNew] = useState({ code: '', name: '', group: 'S' as ItemCode['group'] });
  const icDup = (code: string, exceptId?: string) => itemCodes.some((c) => c.id !== exceptId && c.code.toUpperCase() === code.trim().toUpperCase());
  const me = getCurrentUserId();
  const myProfile = profiles.find((p) => p.id === me);
  // az admin nem üzleti partner: a részesedés-kártyán nem szerepel;
  // a hozzáférés-kezelés az adminé (amíg nincs admin: mindenkié)
  const partners = profiles.filter((p) => !p.is_admin && !p.worker_id);
  const canManageAccess = !!myProfile?.is_admin || !profiles.some((p) => p.is_admin);

  // részesedés-módosítási javaslatok (a másik fél beleegyezése kell)
  const shareRequests = useTable<ShareChangeRequest>('share_change_requests');
  const pendingReq = shareRequests.find((r) => r.status === 'pending');

  const [rates, setRates] = useState<Record<string, string>>({});
  const [shares, setShares] = useState<Record<string, number>>({});
  const [threshold, setThreshold] = useState('');
  const [newCat, setNewCat] = useState('');
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const [theme, setThemeState] = useState<ThemePref>(getThemePref());
  // egyszerre egy szakasz van nyitva; ha az én jóváhagyásomra vár részesedés-javaslat, az nyílik ki
  // ?open=rates: az export oldal „Díjak módosítása” gombja egyből a Díjak részt nyitja
  const { open: openParam } = useLocalSearchParams<{ open?: string }>();
  const [open, setOpen] = useState<string | null>(() => (openParam ? String(openParam) : pendingReq && pendingReq.proposed_by !== me ? 'shares' : null));
  const tog = (id: string) => setOpen((cur) => (cur === id ? null : id));

  // zárt regisztráció: csak az itt engedélyezett e-mailek regisztrálhatnak
  const allowed = useOnlineView<{ email: string; is_admin?: boolean }[]>(
    'allowed-emails',
    () => fetchView('allowed_emails', (q) => q.order('email')),
    [],
  );
  const [newEmail, setNewEmail] = useState('');

  const addAllowed = async () => {
    const email = newEmail.trim().toLowerCase();
    if (!/^\S+@\S+\.\S+$/.test(email)) { notify('Hiba', 'Adj meg érvényes e-mail címet.'); return; }
    const { error } = await supabase.from('allowed_emails').insert({ email });
    if (error && !error.message.includes('duplicate')) notify('Hiba', error.message);
    setNewEmail('');
    void allowed.refresh();
  };

  const removeAllowed = async (email: string) => {
    if (!await confirmDialog('Hozzáférés visszavonása', `${email}\n\nEzzel az e-mail címmel többé nem lehet regisztrálni. A már létező fiókot nem érinti.`, 'Visszavonás', true)) return;
    const { error } = await supabase.from('allowed_emails').delete().eq('email', email);
    if (error) notify('Hiba', error.message);
    void allowed.refresh();
  };

  useEffect(() => {
    if (settings && loadedFor !== 'rates') {
      setRates({
        company_hourly_rate: String(Number(settings.company_hourly_rate) || ''),
        company_daily_rate: String(Number(settings.company_daily_rate) || ''),
        company_project_rate: String(Number(settings.company_project_rate) || ''),
        individual_hourly_rate: String(Number(settings.individual_hourly_rate) || ''),
        individual_daily_rate: String(Number(settings.individual_daily_rate) || ''),
        individual_project_rate: String(Number(settings.individual_project_rate) || ''),
        company_callout_fee: settings.company_callout_fee != null ? String(Number(settings.company_callout_fee)) : '',
        individual_callout_fee: settings.individual_callout_fee != null ? String(Number(settings.individual_callout_fee)) : '',
        out_hourly_rate: String(Number(settings.out_hourly_rate) || ''),
        out_daily_rate: String(Number(settings.out_daily_rate) || ''),
        out_project_rate: String(Number(settings.out_project_rate) || ''),
        out_callout_fee: settings.out_callout_fee != null ? String(Number(settings.out_callout_fee)) : '',
        worksheet_worker_name: String(settings.worksheet_worker_name ?? ''),
        default_vat_rate: String(Number(settings.default_vat_rate)),
        default_payment_days: String(Number(settings.default_payment_days) || 8),
      });
      setLoadedFor('rates');
    }
  }, [settings, loadedFor]);

  // ha a szerveren változik a részesedés (pl. jóváhagyott javaslat),
  // a csúszkák álljanak át az új értékre
  const shareKey = partners.map((p) => `${p.id}:${Math.round(Number(p.profit_share_percent))}`).join(',');
  useEffect(() => {
    if (partners.length) {
      setShares(Object.fromEntries(partners.map((p) => [p.id, Math.round(Number(p.profit_share_percent))])));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shareKey]);

  useEffect(() => {
    if (myProfile && threshold === '') {
      setThreshold(String(Number(myProfile.big_expense_threshold)));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profiles.length, myProfile?.id]);

  // a munkavállaló ennyi napig látja a kész feladatait (alap: 35)
  const [doneDays, setDoneDays] = useState<string | null>(null);
  const doneDaysNow = Number(settings?.worker_done_visible_days ?? 35);
  const saveDoneDays = () => {
    if (!settings) return;
    const raw = String(doneDays ?? '').trim();
    const n = Number(raw);
    if (raw === '' || !Number.isInteger(n) || n < 0 || n > 3650) { notify('Hibás érték', 'Egész számot adj meg 0 és 3650 között (0 = a kész feladat azonnal eltűnik a munkavállalónál).'); return; }
    updateRow('app_settings', '1' as any, { worker_done_visible_days: n });
    setDoneDays(null);
    notify('Mentve', n === 0 ? 'A munkavállalók a kész feladataikat nem látják.' : `A munkavállalók ${n} napig látják a kész feladataikat.`);
  };

  const saveRates = () => {
    if (!settings) return;
    updateRow('app_settings', '1' as any, Object.fromEntries(
      // kiszállási díj: üres = nincs megadva (1 óra bére), 0 = nincs díj
      Object.entries(rates).map(([k, v]) => [k,
        // a munkalap neve szöveg (üres = a munkavállaló neve); a kiszállási díj: üres = nincs megadva (1 óra bére), 0 = nincs díj
        k === 'worksheet_worker_name' ? (String(v ?? '').trim().slice(0, 120) || null)
          : k.endsWith('_callout_fee') ? (String(v ?? '').trim() === '' ? null : parseAmount(v)) : parseAmount(v)]),
    ));
    notify('Mentve', 'Alapértelmezett díjak frissítve.');
  };

  /** Csúszka-állítás: a többi partner arányosan kapja a maradékot, így
   *  az összeg mindig pontosan 100. */
  const setShare = (id: string, val: number) => {
    const others = partners.filter((p) => p.id !== id);
    const rest = 100 - val;
    const prevSum = others.reduce((s, p) => s + (shares[p.id] ?? 0), 0);
    const next: Record<string, number> = { ...shares, [id]: val };
    let acc = 0;
    others.forEach((p, i) => {
      const w = prevSum > 0 ? (shares[p.id] ?? 0) / prevSum : 1 / others.length;
      const v = i === others.length - 1 ? rest - acc : Math.round(rest * w);
      next[p.id] = Math.max(0, v);
      acc += v;
    });
    setShares(next);
  };

  const sharesChanged = partners.some((p) => Math.round(Number(p.profit_share_percent)) !== (shares[p.id] ?? 0));

  const proposeShares = async () => {
    try {
      const status = await callRpc<string>('propose_profit_shares', {
        p_shares: partners.map((p) => ({ user_id: p.id, percent: shares[p.id] ?? 0 })),
      });
      void syncNow();
      if (status === 'approved') notify('Mentve ✅', 'A részesedés a mai naptól érvényes. A korábbi tételeket nem érinti.');
      else notify('Javaslat elküldve 🤝', 'A módosításhoz a másik fél beleegyezése kell — jóváhagyás után, annak napjától érvényes. A korábbi tételeket nem érinti.');
    } catch (e: any) {
      notify('Hiba', String(e?.message ?? e));
    }
  };

  const decideShares = async (id: string, approve: boolean) => {
    try {
      const status = await callRpc<string>('decide_share_change', { p_id: id, p_approve: approve });
      void syncNow();
      if (status === 'approved') notify('Jóváhagyva ✅', 'Az új részesedés a mai naptól érvényes. A korábbi tételeket nem érinti.');
      else if (status === 'rejected') notify('Elutasítva', 'A részesedések változatlanok maradtak.');
      else notify('Visszavonva', 'A javaslatot visszavontad.');
    } catch (e: any) {
      notify('Hiba', String(e?.message ?? e));
    }
  };

  const saveNotif = () => {
    if (!myProfile) return;
    updateRow('profiles', myProfile.id, { big_expense_threshold: parseAmount(threshold) });
    notify('Mentve', 'Értesítési beállítások frissítve.');
  };

  const toggleNotif = (field: keyof Profile) => {
    if (!myProfile) return;
    updateRow('profiles', myProfile.id, { [field]: !myProfile[field] });
  };

  if (!settings) return <Screen><Sub>Beállítások betöltése (első szinkron)…</Sub></Screen>;

  const RATE_ROWS: { label: string; ind: string; comp: string; ph?: string }[] = [
    { label: 'Órabér', ind: 'individual_hourly_rate', comp: 'company_hourly_rate' },
    { label: 'Napi díj', ind: 'individual_daily_rate', comp: 'company_daily_rate' },
    { label: 'Projektdíj', ind: 'individual_project_rate', comp: 'company_project_rate' },
    { label: 'Kiszállás', ind: 'individual_callout_fee', comp: 'company_callout_fee', ph: '1 óra' },
  ];
  const setRate = (k: string, v: string) => setRates({ ...rates, [k]: v });
  const notifOn = myProfile ? [myProfile.notify_comments, myProfile.notify_big_expense, myProfile.notify_weekly, myProfile.notify_overdue].filter(Boolean).length : 0;
  const allowedList = (allowed.data ?? []).filter((x) => !x.is_admin);

  return (
    <Screen>
      <Section icon="👤" title="Fiókom" summary={myProfile?.display_name ?? ''} open={open === 'account'} onToggle={() => tog('account')}>
        <PartnerAccountCard bare />
      </Section>

      <Section icon="🌗" title="Megjelenés" summary={theme === 'auto' ? 'Automatikus (a készülék szerint)' : theme === 'dark' ? 'Sötét' : 'Világos'} open={open === 'theme'} onToggle={() => tog('theme')}>
        <Segmented
          options={[{ value: 'auto', label: '📱 Automatikus' }, { value: 'light', label: '☀️ Világos' }, { value: 'dark', label: '🌙 Sötét' }]}
          value={theme}
          onChange={(v: ThemePref) => { setThemePref(v); setThemeState(v); }}
        />
        <Sub>Automatikus: a telefon (vagy a böngésző) világos / sötét beállítását követi. Csak ezen az eszközön érvényes.</Sub>
      </Section>

      <Section icon="💰" title="Díjak" open={open === 'rates'} onToggle={() => tog('rates')}
        summary={`órabér ${rates.individual_hourly_rate || '—'} / ${rates.company_hourly_rate || '—'} Ft`}>
        <Text style={{ fontSize: 14, fontWeight: '800', color: C.text }}>👷 Munkavállalók díjai</Text>
        <Sub>Alapértelmezett díjak (Ft). A munkavállalónál megadott egyedi díj ezeket felülírja.</Sub>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Text style={{ width: 78 }} />
          {['Magánsz.', 'Céges'].map((h) => (
            <Text key={h} style={{ flex: 1, textAlign: 'center', fontSize: 12, fontWeight: '700', color: C.sub }}>{h}</Text>
          ))}
        </View>
        {RATE_ROWS.map((r) => (
          <View key={r.label} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Text style={{ width: 78, fontSize: 13, fontWeight: '600', color: C.text }}>{r.label}</Text>
            <Cell value={rates[r.ind] ?? ''} onChange={(v) => setRate(r.ind, v)} placeholder={r.ph} />
            <Cell value={rates[r.comp] ?? ''} onChange={(v) => setRate(r.comp, v)} placeholder={r.ph} />
          </View>
        ))}
        <Sub style={{ fontSize: 11 }}>Kiszállás: helyszínenként és naponként egyszer. Üres = 1 óra bére, 0 = nincs díj.</Sub>

        <Text style={{ fontSize: 14, fontWeight: '800', color: C.text, marginTop: 6 }}>🧾 Elszámolás az ügyfél felé</Text>
        <Sub>Amit a megrendelőnek számlázol. Elég itt egyszer megadni: az „Elszámolás az ügyfél felé” Excel (Pénzügy › Export, illetve a feladat oldala) mindig ezzel számol.</Sub>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Text style={{ flex: 2, fontSize: 13, fontWeight: '600', color: C.text }}>Órabér az ügyfél felé (Ft / megkezdett óra)</Text>
          <Cell value={rates.out_hourly_rate ?? ''} onChange={(v) => setRate('out_hourly_rate', v)} />
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Text style={{ flex: 2, fontSize: 13, fontWeight: '600', color: C.text }}>Kiszállási díj az ügyfél felé (Ft / alkalom)</Text>
          <Cell value={rates.out_callout_fee ?? ''} onChange={(v) => setRate('out_callout_fee', v)} />
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Text style={{ flex: 2, fontSize: 13, fontWeight: '600', color: C.text }}>Munkavégző neve a munkalapon (cégnév)</Text>
          <Cell text value={rates.worksheet_worker_name ?? ''} onChange={(v) => setRate('worksheet_worker_name', v)} placeholder="üres = a munkavállaló neve" />
        </View>
        <Sub style={{ fontSize: 11 }}>Ha ki van töltve, minden karbantartási munkalap „Munkavégző neve” mezőjébe ez kerül a munkavállaló neve helyett.</Sub>

        <Text style={{ fontSize: 14, fontWeight: '800', color: C.text, marginTop: 6 }}>Egyéb</Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Text style={{ flex: 2, fontSize: 13, fontWeight: '600', color: C.text }}>Alapértelmezett ÁFA (%)</Text>
          <Cell value={rates.default_vat_rate ?? '27'} onChange={(v) => setRate('default_vat_rate', v)} />
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Text style={{ flex: 2, fontSize: 13, fontWeight: '600', color: C.text }}>Fizetési határidő (nap)</Text>
          <Cell value={rates.default_payment_days ?? '8'} onChange={(v) => setRate('default_payment_days', v)} />
        </View>
        <Btn title="Díjak mentése" onPress={saveRates} />
      </Section>

      <Section icon="🤝" title="Profitrészesedés" open={open === 'shares'} onToggle={() => tog('shares')}
        summary={pendingReq ? '⏳ függő javaslat' : partners.map((p) => `${p.display_name} ${Math.round(Number(p.profit_share_percent ?? 0))}%`).join(' · ')}>
        {pendingReq ? (
          <>
            <Sub>🤝 Függőben lévő módosítási javaslat ({hd(pendingReq.created_at)}, javasolta: {profiles.find((p) => p.id === pendingReq.proposed_by)?.display_name ?? '?'}):</Sub>
            {pendingReq.shares.map((s) => (
              <Body key={s.user_id} style={{ fontWeight: '700' }}>
                {profiles.find((p) => p.id === s.user_id)?.display_name ?? '?'}: {Number(s.percent)}%
                <Body style={{ fontWeight: '400', color: C.sub }}>
                  {'  '}(most: {Math.round(Number(profiles.find((p) => p.id === s.user_id)?.profit_share_percent ?? 0))}%)
                </Body>
              </Body>
            ))}
            <Sub>Jóváhagyás után az új arány annak napjától érvényes — a korábbi tételek a régi arányban maradnak.</Sub>
            {pendingReq.proposed_by === me ? (
              <Btn title="Javaslat visszavonása" kind="ghost" onPress={() => void decideShares(pendingReq.id, false)} />
            ) : myProfile && !myProfile.is_admin && !myProfile.worker_id ? (
              <View style={{ flexDirection: 'row', gap: S.md }}>
                <View style={{ flex: 1 }}><Btn title="Elutasítom" kind="ghost" onPress={() => void decideShares(pendingReq.id, false)} /></View>
                <View style={{ flex: 1 }}><Btn title="Jóváhagyom ✓" onPress={() => void decideShares(pendingReq.id, true)} /></View>
              </View>
            ) : (
              <Sub>A másik fél döntésére vár.</Sub>
            )}
          </>
        ) : (
          <>
            <Sub>A módosításhoz a másik fél beleegyezése kell, és csak a jóváhagyás napjától érvényes.</Sub>
            {partners.map((p) => (
              <View key={p.id} style={{ gap: 2 }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                  <Body style={{ fontWeight: '600' }}>{p.display_name}</Body>
                  <Body style={{ fontWeight: '800', color: C.primary }}>{shares[p.id] ?? 0}%</Body>
                </View>
                <PercentSlider value={shares[p.id] ?? 0} onChange={(v) => setShare(p.id, v)} />
              </View>
            ))}
            <Btn
              title={partners.length > 1 ? 'Módosítás javaslása 🤝' : 'Részesedés mentése'}
              onPress={() => void proposeShares()}
              disabled={!sharesChanged}
            />
          </>
        )}
      </Section>

      <Section icon="👷" title="Munkavállalók" summary={doneDaysNow === 0 ? 'kész feladatot nem látnak' : `kész feladat ${doneDaysNow} napig látszik`} open={open === 'workers'} onToggle={() => tog('workers')}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Text style={{ flex: 2, fontSize: 13, fontWeight: '600', color: C.text }}>Kész feladat ennyi napig látszik (nap)</Text>
          <Cell value={doneDays ?? String(doneDaysNow)} onChange={setDoneDays} />
          <Btn title="Mentés" kind="ghost" small onPress={saveDoneDays} />
        </View>
        <Sub>A munkavállaló a készre jelentéstől számítva ennyi napig látja a kész feladatait (csak megnézni tudja, módosítani nem). Utána eltűnnek nála — a vezetőknél minden megmarad. 0 = a kész feladat azonnal eltűnik.</Sub>
      </Section>

      <Section icon="🔔" title="Értesítések" summary={`${notifOn} bekapcsolva`} open={open === 'notif'} onToggle={() => tog('notif')}>
        {myProfile ? (
          <>
            {Platform.OS === 'web' ? <><WebPushRow /><Divider /></> : null}
            <Check checked={myProfile.notify_comments} onToggle={() => toggleNotif('notify_comments')} label="Komment az általam rögzített tételhez" />
            <Check checked={myProfile.notify_big_expense} onToggle={() => toggleNotif('notify_big_expense')} label="Nagy költés riasztás" />
            {myProfile.notify_big_expense ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Text style={{ flex: 2, fontSize: 13, fontWeight: '600', color: C.text }}>Riasztási küszöb (Ft)</Text>
                <Cell value={threshold} onChange={setThreshold} />
                <Btn title="Mentés" kind="ghost" small onPress={saveNotif} />
              </View>
            ) : null}
            <Check checked={myProfile.notify_weekly} onToggle={() => toggleNotif('notify_weekly')} label="Heti összefoglaló (péntek délután)" />
            <Check checked={myProfile.notify_overdue} onToggle={() => toggleNotif('notify_overdue')} label="Régi kifizetetlen bér / be nem folyt számla" />
          </>
        ) : null}
      </Section>

      {canManageAccess ? (
        <Section icon="🔐" title="Hozzáférés" summary={`${allowedList.length} e-mail`} open={open === 'access'} onToggle={() => tog('access')}>
          <Sub>Csak az itt engedélyezett e-mail címekkel lehet vezetőként regisztrálni. A meglévő fiókokat nem érinti.</Sub>
          {allowedList.map((a) => (
            <View key={a.email} style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Body style={{ flex: 1 }}>{a.email}</Body>
              <Btn title="Visszavon" kind="ghost" small onPress={() => void removeAllowed(a.email)} />
            </View>
          ))}
          {allowed.fromCache ? <Sub style={{ color: C.warning }}>⚠️ Offline — a lista kezeléséhez internet kell.</Sub> : null}
          <View style={{ flexDirection: 'row', gap: S.sm, alignItems: 'flex-end' }}>
            <View style={{ flex: 1 }}>
              <Input value={newEmail} onChangeText={setNewEmail}
                placeholder="új e-mail, pl. tars@pelda.hu" keyboardType="email-address" autoCapitalize="none" />
            </View>
            <Btn title="Engedélyez" small onPress={() => void addAllowed()} />
          </View>
        </Section>
      ) : null}

      <Section icon="🔖" title="Cikktörzs-kódok" summary={`${itemCodes.length} db`} open={open === 'codes'} onToggle={() => tog('codes')}>
        <Sub>Az új feladat űrlapjának legördülője. S = kivitelezés / szolgáltatás / karbantartás, A = anyagbeszerzés. A törölt kód a korábbi feladatokon megmarad.</Sub>
        {(['S', 'A'] as const).map((g) => (
          <View key={g} style={{ gap: 4 }}>
            <Body style={{ fontWeight: '800' }}>{ITEM_GROUP_LABEL[g]}</Body>
            {itemCodes.filter((c) => c.group === g).map((c) => icEdit?.id === c.id ? (
              <View key={c.id} style={{ gap: S.sm, backgroundColor: C.bg, borderRadius: 8, padding: S.sm }}>
                <View style={{ flexDirection: 'row', gap: S.sm }}>
                  <View style={{ width: 110 }}><Input label="Kód" value={icEdit.code} onChangeText={(v) => setIcEdit({ ...icEdit, code: v })} autoCapitalize="none" /></View>
                  <View style={{ flex: 1 }}><Input label="Megnevezés" value={icEdit.name} onChangeText={(v) => setIcEdit({ ...icEdit, name: v })} /></View>
                </View>
                <Segmented value={icEdit.group} onChange={(v) => setIcEdit({ ...icEdit, group: v as ItemCode['group'] })}
                  options={[{ value: 'S', label: 'Kivitelezés' }, { value: 'A', label: 'Anyagbeszerzés' }]} />
                <View style={{ flexDirection: 'row', gap: S.sm }}>
                  <View style={{ flex: 1 }}><Btn title="Mégse" kind="ghost" small onPress={() => setIcEdit(null)} /></View>
                  <View style={{ flex: 1 }}><Btn title="Mentés" small onPress={() => {
                    const code = icEdit.code.trim().toUpperCase(), name = icEdit.name.trim();
                    if (!code || !name) { notify('Cikktörzs-kód', 'A kód és a megnevezés is kell.'); return; }
                    if (icDup(code, c.id)) { notify('Cikktörzs-kód', 'Ez a kód már szerepel a listában.'); return; }
                    updateRow('item_codes', c.id, { code, name, group: icEdit.group });
                    setIcEdit(null);
                  }} /></View>
                </View>
              </View>
            ) : (
              <View key={c.id} style={{ flexDirection: 'row', alignItems: 'center', gap: S.sm, paddingVertical: 4, borderBottomWidth: 1, borderBottomColor: C.border }}>
                <Text style={{ width: 52, color: C.text, fontWeight: '800', fontSize: 13 }}>{c.code}</Text>
                <Text style={{ flex: 1, color: C.text, fontSize: 14 }}>{c.name}</Text>
                <Btn title="✏️" kind="ghost" small onPress={() => setIcEdit({ id: c.id, code: c.code, name: c.name, group: c.group })} />
                <Btn title="✕" kind="ghost" small onPress={() => {
                  void confirmDialog('Kód törlése', `${c.code} ${c.name}\n\nA korábbi feladatokon megmarad, csak új feladathoz nem lesz választható.`, 'Törlés', true)
                    .then((ok) => { if (ok) softDeleteRow('item_codes', c.id); });
                }} />
              </View>
            ))}
          </View>
        ))}
        <View style={{ gap: S.sm, backgroundColor: C.bg, borderRadius: 8, padding: S.sm }}>
          <Sub style={{ fontWeight: '700' }}>Új kód</Sub>
          <View style={{ flexDirection: 'row', gap: S.sm }}>
            <View style={{ width: 110 }}><Input label="Kód" value={icNew.code} onChangeText={(v) => setIcNew({ ...icNew, code: v })} placeholder="pl. 009S" autoCapitalize="none" /></View>
            <View style={{ flex: 1 }}><Input label="Megnevezés" value={icNew.name} onChangeText={(v) => setIcNew({ ...icNew, name: v })} placeholder="pl. Festés" /></View>
          </View>
          <Segmented value={icNew.group} onChange={(v) => setIcNew({ ...icNew, group: v as ItemCode['group'] })}
            options={[{ value: 'S', label: 'Kivitelezés' }, { value: 'A', label: 'Anyagbeszerzés' }]} />
          <Btn title="Felvesz" small onPress={() => {
            const code = icNew.code.trim().toUpperCase(), name = icNew.name.trim();
            if (!code || !name) { notify('Cikktörzs-kód', 'A kód és a megnevezés is kell.'); return; }
            if (icDup(code)) { notify('Cikktörzs-kód', 'Ez a kód már szerepel a listában.'); return; }
            insertRow('item_codes', { code, name, group: icNew.group, position: 100, created_by: getCurrentUserId() });
            setIcNew({ code: '', name: '', group: icNew.group });
          }} />
        </View>
      </Section>

      <Section icon="🏷️" title="Költség-kategóriák" summary={`${categories.length} db`} open={open === 'cats'} onToggle={() => tog('cats')}>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
          {categories.map((c) => (
            <Pressable key={c.id} onPress={() => {
              void confirmDialog(
                'Kategória törlése',
                `${c.name}\n\nA korábbi költségeken megmarad, csak új költséghez nem lesz választható.`,
                'Törlés', true,
              ).then((ok) => { if (ok) softDeleteRow('expense_categories', c.id); });
            }} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: C.chipBg, borderRadius: 999, paddingVertical: 6, paddingHorizontal: 12, opacity: pressed ? 0.7 : 1 })}>
              <Text style={{ color: C.text, fontSize: 13, fontWeight: '600' }}>{c.name}</Text>
              <Text style={{ color: C.sub, fontSize: 13 }}>✕</Text>
            </Pressable>
          ))}
        </View>
        <View style={{ flexDirection: 'row', gap: S.sm, alignItems: 'flex-end' }}>
          <View style={{ flex: 1 }}>
            <Input value={newCat} onChangeText={setNewCat} placeholder="új kategória, pl. Bérleti díj" />
          </View>
          <Btn title="Felvesz" small onPress={() => {
            if (!newCat.trim()) return;
            insertRow('expense_categories', { name: newCat.trim(), is_builtin: false });
            setNewCat('');
          }} />
        </View>
      </Section>
    </Screen>
  );
}

/** Vezetői oldal: munkavállalói fiók nem nyithatja meg (a hookok
 *  sorrendje miatt külön burkolóban, nem a komponensen belüli korai visszatéréssel). */
export default function Settings() {
  if (useIsWorker()) return <Screen><Empty text="Nincs jogosultságod ehhez az oldalhoz." /></Screen>;
  return <SettingsInner />;
}
