// Unit tests read texts in English, as the extension shows them by default.
import { setMessages } from '../src/i18n';
import en from '../public/_locales/en/messages.json';

setMessages('en', en);
