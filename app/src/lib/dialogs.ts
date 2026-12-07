// Platformfüggetlen dialógusok. A react-native-web Alert-je ÜRES
// függvény (no-op), a natív window.confirm-ot pedig egyes beágyazott
// böngészők elnyelik — ezért saját, appon belüli ablakot használunk
// (DialogHost, a gyökér layoutban). Ha az még nincs felcsatolva,
// visszaesünk a platform natív megoldására.

import { Alert, Platform } from 'react-native';

export type DialogRequest = {
  title: string;
  message: string;
  okLabel: string;
  destructive: boolean;
  /** a „Mégse” gomb felirata (pl. kétirányú választásnál: „Galéria”) */
  cancelLabel?: string;
  alertOnly: boolean;
  /** true = fő gomb, false = „Mégse” gomb, null = az ablak mellé koppintott / Escape (elvetés) */
  resolve: (ok: boolean | null) => void;
};

let host: ((r: DialogRequest) => void) | null = null;

/** A DialogHost hívja mountoláskor; a visszaadott függvény leiratkozik. */
export function registerDialogHost(fn: (r: DialogRequest) => void): () => void {
  host = fn;
  return () => {
    if (host === fn) host = null;
  };
}

export function notify(title: string, message?: string): void {
  if (host) {
    host({ title, message: message ?? '', okLabel: 'OK', destructive: false, alertOnly: true, resolve: () => {} });
  } else if (Platform.OS === 'web') {
    // eslint-disable-next-line no-alert
    window.alert(message ? `${title}\n\n${message}` : title);
  } else {
    Alert.alert(title, message);
  }
}

/**
 * Igen/nem kérdés. Az ablak mellé koppintás (vagy Escape) ugyanaz, mint a „Mégse” → false.
 * Ha a „Mégse” gomb is tényleges választás (pl. „Csak Excel” / „Munkalapokkal”), a chooseDialog kell,
 * ami az elvetést külön (null) adja vissza.
 */
export function confirmDialog(
  title: string,
  message: string,
  okLabel = 'OK',
  destructive = false,
  cancelLabel = 'Mégse',
): Promise<boolean> {
  return chooseDialog(title, message, okLabel, destructive, cancelLabel).then((r) => r === true);
}

/** Kétirányú választás: true = okLabel, false = cancelLabel, null = elvetve (mellé koppintott / Escape / vissza gomb). */
export function chooseDialog(
  title: string,
  message: string,
  okLabel = 'OK',
  destructive = false,
  cancelLabel = 'Mégse',
): Promise<boolean | null> {
  if (host) {
    return new Promise((resolve) => {
      host!({ title, message, okLabel, destructive, cancelLabel, alertOnly: false, resolve });
    });
  }
  if (Platform.OS === 'web') {
    // eslint-disable-next-line no-alert
    return Promise.resolve(window.confirm(`${title}\n\n${message}`));
  }
  return new Promise((resolve) => {
    Alert.alert(title, message, [
      { text: cancelLabel, style: 'cancel', onPress: () => resolve(false) },
      { text: okLabel, style: destructive ? 'destructive' : 'default', onPress: () => resolve(true) },
    ], { cancelable: true, onDismiss: () => resolve(null) });
  });
}
