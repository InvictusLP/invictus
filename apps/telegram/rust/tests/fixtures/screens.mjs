const web = 'https://app.example.org';
const open = { text: 'Open INVICTUS', url: web + '/', style: 'primary' };
const help = { text: 'Help', callback_data: 'v1:help' };
const refresh = { text: 'Refresh', callback_data: 'v1:home' };
const actions = [[open], [{ text: 'Alerts · 3', url: web + '/alerts' }], [refresh, help]];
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
    '<b>How to use INVICTUS</b>\nOpen Account on the web to get a link code. Send it here to receive alerts.\nUse /menu to check your status.\nThe bot never holds or asks for your private key.',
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
    [[{ text: 'View position', style: 'primary', url: web + '/positions?id=7' }]],
  ),
};
