const web = 'https://app.example.org';
const open = { text: 'Open INVICTUS', url: web + '/', style: 'primary' };
const help = { text: 'Help', callback_data: 'v1:help' };
const refresh = { text: 'Refresh', callback_data: 'v1:home' };
const go = (text, verb) => ({ text, callback_data: 'v1:' + verb });
const actions = [
  [{ ...go('Positions', 'positions'), style: 'primary' }, go('Result', 'result')],
  [go('Alerts · 3', 'alerts'), go('Wallet', 'wallet'), go('Settings', 'settings')],
  [refresh, help],
  [openWithoutStyle()],
];
function openWithoutStyle() {
  return { text: open.text, url: open.url };
}
const screen = (text, inline_keyboard = [[open], [refresh, help]]) => ({
  parse_mode: 'HTML',
  text,
  reply_markup: { inline_keyboard },
  link_preview_options: { is_disabled: true },
});
export const screens = {
  welcome: screen(
    '<b>Welcome to INVICTUS</b>\nGet your alerts here. Open Account on the web and send your link code here.',
    [[{ ...open, text: 'Connect my account' }], [refresh, help]],
  ),
  home: screen('<b>INVICTUS</b>\nThis chat is linked.\n\n3 unread alerts · 5 active rules', actions),
  linked: screen("<b>You're connected</b>\nYour alerts will arrive here.\n3 unread alerts · 5 active rules", actions),
  help: screen(
    '<b>How to use INVICTUS</b>\nGet a link code in Account on the web and send it here.\nUse /menu to see your positions, results and wallets. Choose Alerts to read notifications or mute a rule.\nThe bot never holds or asks for your private key.',
    [[{ text: 'Back', callback_data: 'v1:home' }]],
  ),
  unknown: screen('Use Refresh to check your link or Help to get started.'),
  invalid: screen('<b>That code no longer works</b>\nGet a new code in Account and send it here.', [
    [{ ...open, text: 'Get a new code' }],
    [refresh, help],
  ]),
  taken: screen('<b>This chat is already linked</b>\nCheck your linked account before trying again.'),
  failed: screen('<b>We couldn’t confirm the link</b>\nRefresh to check your status or get a new code in Account.'),
  unavailable: screen('<b>INVICTUS</b>\nYour status is unavailable. Try again in a moment.', [
    [{ text: 'Retry', callback_data: 'v1:home' }, help],
  ]),
  alert: screen(
    '<b>ETH &amp; USDC</b>\n&lt;a&gt;\nSecond item\n\nSaved <tg-time unix="1800000000" format="Dt">15 Jan 2027, 08:00 UTC</tg-time>',
    [[{ text: 'Open position', style: 'primary', url: web + '/positions?id=7' }]],
  ),
};
