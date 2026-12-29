// Things a phone app can't do by itself: connect straight to a mail server, or be reached by other devices.
const no = () => { throw new Error('This kind of mailbox needs a Hearth server. On the phone, Outlook.com and Microsoft 365 work.'); };
module.exports = { ImapFlow: class { constructor() { no(); } }, get: no, post: no, toString: async () => '', lanAddresses: () => [], mountWeb: () => {}, networkInterfaces: () => ({}), hostname: () => 'phone', tmpdir: () => '/tmp', platform: () => 'phone', EOL: '\n' };
