import type {ThreadDetail} from '../../interfaces/control-center/src/lib/codex-chat/types';
export function readBoundFactoryProgress(options:{root:string;stateRoot:string;agentParent?:string;slug?:string;target?:string;initialMaxTokens?:number;chatId:string;connectorId:string;model?:string|null;effort?:string|null;turnActive?:boolean}):ThreadDetail['factoryControl'];
