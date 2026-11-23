import { translateDriveFile, translateDriveFolder, type DriveTranslateOptions } from "../src/index.js";
import { FakeGoogle, fakeFetch, M, type FFile } from "./fake/google.js";
import { FakeLoqua, type FakeLoquaOptions } from "./fake/loqua.js";
import { makeDoc, paragraphsOf, renderDoc, type BlockSpec } from "./fake/docmodel.js";

export function setup(lopts: FakeLoquaOptions = {}) {
  const g = new FakeGoogle();
  const loqua = new FakeLoqua(lopts);
  const base = (over: Partial<DriveTranslateOptions> = {}): DriveTranslateOptions => ({
    auth: { accessToken: () => g.token },
    loqua,
    locales: ["es"],
    fetch: fakeFetch(g),
    retryBaseMs: 0,
    ...over,
  });
  const file = (id: string, over: Partial<DriveTranslateOptions> = {}) => translateDriveFile({ ...base(over), fileId: id });
  const folder = (id: string, over: Partial<Parameters<typeof translateDriveFolder>[0]> = {}) => translateDriveFolder({ ...base(), folderId: id, ...over });
  const addDoc = (name: string, blocks: BlockSpec[], extra?: Parameters<typeof makeDoc>[1], tabbed = false, parents: string[] = ["root-folder"]): FFile =>
    g.add({ name, mimeType: M.doc, doc: makeDoc(blocks, extra, tabbed), parents });
  const read = (f: FFile) => paragraphsOf(renderDoc(f.doc!, f.id, f.name));
  const copies = (srcId: string) => g.live().filter((f) => f.appProperties?.loquaSourceId === srcId);
  return { g, loqua, base, file, folder, addDoc, read, copies };
}
