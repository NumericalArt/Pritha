import {NativeAcpDriver} from './native-acp-driver';
import type {TaskChatBackend} from '../driver-types';

export class GoogleDriver extends NativeAcpDriver {
  constructor(attachments:TaskChatBackend['attachments']){super('google',attachments);}
}
