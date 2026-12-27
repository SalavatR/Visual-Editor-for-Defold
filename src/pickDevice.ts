// Asks where to run the game: a device that was found in the network, or an address.
import * as vscode from 'vscode';
import { parseAddress } from './host/device';
import { discover } from './host/discover';

type Item = vscode.QuickPickItem & { address: string };

export function pickDevice(last: string | undefined): Promise<string | undefined> {
  return new Promise(done => {
    const pick = vscode.window.createQuickPick<Item>();
    pick.title = 'Run on Phone or Another Device';
    pick.placeholder = 'Start a debug build of the game on the device, in the same network. Or type its address, such as 192.168.1.20';
    pick.busy = true;
    pick.matchOnDescription = pick.matchOnDetail = true;
    pick.ignoreFocusOut = true;
    const found: Item[] = [];
    const show = () => {
      const typed = pick.value.trim();
      const list = [...found];
      if (parseAddress(typed) && !found.some(f => f.address === typed)) list.unshift({ label: `$(plug) ${typed}`, description: 'this address', address: typed, alwaysShow: true });
      else if (!typed && last && !found.some(f => f.address === last)) list.push({ label: `$(history) ${last}`, description: 'used last', address: last });
      pick.items = list;
    };
    const search = discover(g => {
      const address = `${g.host}:${g.port}`;
      const device = { label: `$(${g.here ? 'device-desktop' : 'device-mobile'}) ${g.name.split(' - ')[0] || g.host}`, description: address, detail: [g.platform, g.version && `Defold ${g.version}`, g.here && 'on this computer'].filter(Boolean).join(', '), address };
      // Those on other devices are what this is for.
      if (g.here) found.push(device);
      else found.unshift(device);
      show();
    });
    pick.onDidChangeValue(show);
    let chosen: string | undefined;
    pick.onDidAccept(() => {
      chosen = pick.selectedItems[0]?.address;
      if (chosen) pick.hide();
    });
    pick.onDidHide(() => {
      search.stop();
      pick.dispose();
      done(chosen);
    });
    show();
    pick.show();
  });
}
