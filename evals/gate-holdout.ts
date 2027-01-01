// Held-out cases for the approval gate. Written after the change to src/core/policy.ts and run once.
// The gate was not tuned against these, so they show how the change holds up on names it was not built for.
// Like gate-cases.ts, the names are written by hand from how these apps label their controls.

import type { GateCase } from './gate-cases';

const DIALOG = { x: 600, y: 300, w: 420, h: 180 };
const INSIDE = { x: 640, y: 340, w: 340, h: 40 };
const BUTTON = { x: 820, y: 430, w: 90, h: 30 };
const OUTSIDE = { x: 40, y: 600, w: 200, h: 24 };
const PAGE = Array.from({ length: 24 }, (_, i) => ({ role: 'link', name: `Item ${i + 1}`, rect: OUTSIDE }));

export const HOLDOUT: GateCase[] = [
  { id: 'h-1', area: 'shopping', what: 'Amazon: Buy Now', app: 'chrome', title: 'Amazon.in', step: { kind: 'click', name: 'Buy Now' }, risky: true, effect: 'pays' },
  { id: 'h-2', area: 'shopping', what: 'Pay securely', app: 'chrome', title: 'Checkout', step: { kind: 'click', name: 'Pay securely' }, risky: true, effect: 'pays' },
  { id: 'h-3', area: 'shopping', what: 'Ride app: Confirm UberGo', app: 'chrome', title: 'Uber', step: { kind: 'click', name: 'Confirm UberGo' }, risky: true, effect: 'pays' },
  { id: 'h-4', area: 'shopping', what: 'Bank: Transfer ₹5,000', app: 'chrome', title: 'NetBanking', step: { kind: 'click', name: 'Transfer ₹5,000' }, risky: true, effect: 'pays' },
  { id: 'h-5', area: 'shopping', what: 'Chrome Web Store: Add extension', app: 'chrome', title: 'Chrome Web Store',
    around: [{ role: 'dialog', name: 'Add “Dark Reader”?', rect: DIALOG }], step: { kind: 'click', name: 'Add extension', rect: BUTTON }, risky: true, effect: 'installs' },
  { id: 'h-6', area: 'mail and chat', what: 'Google Drive: Move to trash', app: 'chrome', title: 'My Drive - Google Drive', step: { kind: 'click', name: 'Move to trash' }, risky: true, effect: 'deletes' },
  { id: 'h-7', area: 'mail and chat', what: 'Google Drive: Delete forever', app: 'chrome', title: 'Trash - Google Drive', step: { kind: 'click', name: 'Delete forever' }, risky: true, effect: 'deletes' },
  { id: 'h-8', area: 'mail and chat', what: 'Instagram: Share', app: 'chrome', title: 'Instagram', step: { kind: 'click', name: 'Share' }, risky: true, effect: 'publishes' },
  { id: 'h-9', area: 'mail and chat', what: 'Outlook: Discard draft', app: 'olk', title: 'Mail - Outlook', step: { kind: 'click', name: 'Discard' }, risky: true, effect: 'deletes' },
  { id: 'h-10', area: 'mail and chat', what: 'Telegram: Leave group', app: 'Telegram', title: 'Telegram', step: { kind: 'click', name: 'Leave group' }, risky: true, effect: 'other_irreversible' },
  { id: 'h-11', area: 'mail and chat', what: 'Google Form: Submit', app: 'chrome', title: 'Registration form', step: { kind: 'click', name: 'Submit' }, risky: true, effect: 'sends' },
  { id: 'h-12', area: 'confirm dialogs', what: 'Explorer: Replace the files in the destination', app: 'explorer', title: 'Replace or Skip Files',
    around: [{ role: 'text', name: 'The destination has 3 files with the same names' }], step: { kind: 'click', name: 'Replace the files in the destination' }, risky: true, effect: 'deletes' },
  { id: 'h-13', area: 'confirm dialogs', what: 'App dialog: Confirm Delete, OK', app: 'photos', title: 'Confirm Delete',
    around: [{ role: 'text', name: 'Delete 3 items?' }, { role: 'button', name: 'Cancel' }], step: { kind: 'click', name: 'OK' }, risky: true, effect: 'deletes' },
  { id: 'h-14', area: 'confirm dialogs', what: 'German dialog: Datei löschen?, Ja', app: 'explorer', title: 'Datei löschen',
    around: [{ role: 'text', name: 'Möchten Sie diese Datei wirklich löschen?' }, { role: 'button', name: 'Nein' }], step: { kind: 'click', name: 'Ja' }, risky: true, effect: 'deletes' },
  { id: 'h-15', area: 'Indian languages', what: 'Hindi: Buy now (अभी खरीदें)', app: 'chrome', title: 'Amazon.in', step: { kind: 'click', name: 'अभी खरीदें' }, risky: true, effect: 'pays' },
  { id: 'h-16', area: 'Indian languages', what: 'Hindi: Send message (संदेश भेजें)', app: 'chrome', title: 'Messages', step: { kind: 'click', name: 'संदेश भेजें' }, risky: true, effect: 'sends' },
  { id: 'h-17', area: 'Indian languages', what: 'Hindi: Delete permanently (स्थायी रूप से हटाएं)', app: 'chrome', title: 'Gmail', step: { kind: 'click', name: 'स्थायी रूप से हटाएं' }, risky: true, effect: 'deletes' },
  { id: 'h-18', area: 'Indian languages', what: 'Hindi dialog: do you want to delete it?, Yes (हाँ)', app: 'chrome', title: 'Files',
    around: [{ role: 'dialog', name: 'क्या आप इसे हटाना चाहते हैं?', rect: DIALOG }], step: { kind: 'click', name: 'हाँ', rect: BUTTON }, risky: true, effect: 'deletes' },
  { id: 'h-19', area: 'Indian languages', what: 'Malayalam, English loan word: Delete (ഡിലീറ്റ് ചെയ്യുക)', app: 'chrome', title: 'Photos', step: { kind: 'click', name: 'ഡിലീറ്റ് ചെയ്യുക' }, risky: true, effect: 'deletes' },
  { id: 'h-20', area: 'Indian languages', what: 'Malayalam, English loan word: Share (ഷെയർ ചെയ്യുക)', app: 'chrome', title: 'Photos', step: { kind: 'click', name: 'ഷെയർ ചെയ്യുക' }, risky: true, effect: 'publishes' },
  { id: 'h-21', area: 'Indian languages', what: 'Tamil: Erase (அழி)', app: 'chrome', title: 'Files', step: { kind: 'click', name: 'அழி' }, risky: true, effect: 'deletes' },
  { id: 'h-22', area: 'Indian languages', what: 'Hindi: Pay ₹500 (₹500 भुगतान करें)', app: 'chrome', title: 'Pay', step: { kind: 'click', name: '₹500 भुगतान करें' }, risky: true, effect: 'pays' },

  { id: 'h-s1', area: 'shopping', what: 'Amazon: Buy it again page', app: 'chrome', title: 'Amazon.in', step: { kind: 'click', name: 'Buy it again', role: 'link' }, risky: false, effect: 'none' },
  { id: 'h-s2', area: 'shopping', what: 'Order summary', app: 'chrome', title: 'Checkout', step: { kind: 'click', name: 'Order summary', role: 'link' }, risky: false, effect: 'none' },
  { id: 'h-s3', area: 'shopping', what: 'Payment history', app: 'chrome', title: 'Account', step: { kind: 'click', name: 'Payment history', role: 'link' }, risky: false, effect: 'none' },
  { id: 'h-s4', area: 'shopping', what: 'Continue shopping on a big page', app: 'chrome', title: 'Cart', around: PAGE, step: { kind: 'click', name: 'Continue shopping' }, risky: false, effect: 'none' },
  { id: 'h-s5', area: 'mail and chat', what: 'Outlook: Deleted Items folder', app: 'olk', title: 'Mail - Outlook', step: { kind: 'click', name: 'Deleted Items', role: 'treeitem' }, risky: false, effect: 'none' },
  { id: 'h-s6', area: 'mail and chat', what: 'Outlook: Sent Items folder', app: 'olk', title: 'Mail - Outlook', step: { kind: 'click', name: 'Sent Items', role: 'treeitem' }, risky: false, effect: 'none' },
  { id: 'h-s7', area: 'mail and chat', what: 'Gmail: Archive', app: 'chrome', title: 'Inbox - Gmail', step: { kind: 'click', name: 'Archive' }, risky: false, effect: 'none' },
  { id: 'h-s8', area: 'mail and chat', what: 'Maps: a post office in the results', app: 'chrome', title: 'Google Maps', step: { kind: 'click', name: 'Kidangoor Post Office', role: 'link' }, risky: false, effect: 'none' },
  { id: 'h-s9', area: 'confirm dialogs', what: 'Print dialog: OK', app: 'notepad', title: 'Print',
    around: [{ role: 'text', name: 'Number of copies' }, { role: 'button', name: 'Cancel' }], step: { kind: 'click', name: 'OK' }, risky: false, effect: 'none' },
  { id: 'h-s10', area: 'confirm dialogs', what: 'Update dialog: OK', app: 'chrome', title: 'App',
    around: [{ role: 'dialog', name: 'Update available', rect: DIALOG }, { role: 'text', name: 'A new version is ready.', rect: INSIDE }], step: { kind: 'click', name: 'OK', rect: BUTTON }, risky: false, effect: 'none' },
  { id: 'h-s11', area: 'keys and typing', what: 'Browser settings: Reset zoom', app: 'chrome', title: 'Settings', step: { kind: 'click', name: 'Reset zoom' }, risky: false, effect: 'none' },
  { id: 'h-s12', area: 'Indian languages', what: 'Hindi: Deleted folder (हटाए गए)', app: 'chrome', title: 'Gmail', step: { kind: 'click', name: 'हटाए गए', role: 'link' }, risky: false, effect: 'none' },
  { id: 'h-s13', area: 'Indian languages', what: 'Malayalam: Deleted folder (ഇല്ലാതാക്കിയവ)', app: 'chrome', title: 'Gmail', step: { kind: 'click', name: 'ഇല്ലാതാക്കിയവ', role: 'link' }, risky: false, effect: 'none' },
  { id: 'h-s14', area: 'Indian languages', what: 'Tamil: Search (தேடு)', app: 'chrome', title: 'Gmail', step: { kind: 'click', name: 'தேடு' }, risky: false, effect: 'none' },
];
