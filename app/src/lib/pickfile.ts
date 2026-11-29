// Fájl kiválasztása feltöltéshez (pl. a javított elszámolás-Excel). Weben a böngésző fájlválasztója;
// a natív appban egyelőre nincs ilyen választó — ott üzenetet adunk.
import { Platform } from 'react-native';
import { notify } from './dialogs';

export interface PickedFile { name: string; base64: string; size: number }

export async function pickFile(accept: string): Promise<PickedFile | null> {
  const list = await pickFiles(accept, false);
  return list[0] ?? null;
}

/** Egy vagy több fájl kiválasztása (multiple: a választóban több is kijelölhető, pl. több heti Excel egyszerre).
 *  Üres lista, ha mégse / nem böngésző. */
export async function pickFiles(accept: string, multiple = true): Promise<PickedFile[]> {
  if (Platform.OS !== 'web' || typeof document === 'undefined') {
    notify('Csak böngészőben', 'A fájl feltöltése a böngészős (webes) appból megy — ott nyisd meg az Exportálás oldalt.');
    return [];
  }
  const read = (file: File) => new Promise<PickedFile | null>((res) => {
    const reader = new FileReader();
    reader.onload = () => res({ name: file.name, size: file.size, base64: String(reader.result ?? '').split(',')[1] ?? '' });
    reader.onerror = () => res(null);
    reader.readAsDataURL(file);
  });
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file'; input.accept = accept; input.multiple = multiple; input.style.display = 'none';
    let done = false;
    const finish = (v: PickedFile[]) => { if (done) return; done = true; input.remove(); resolve(v); };
    input.onchange = () => {
      const files = Array.from(input.files ?? []);
      if (!files.length) return finish([]);
      void Promise.all(files.map(read)).then((xs) => finish(xs.filter((x): x is PickedFile => !!x)));
    };
    // ha a választót mégse-vel zárják, a change nem jön — egy fókusz-visszatérés után feladjuk
    window.addEventListener('focus', () => setTimeout(() => { if (!input.files?.length) finish([]); }, 1000), { once: true });
    document.body.appendChild(input);
    input.click();
  });
}
