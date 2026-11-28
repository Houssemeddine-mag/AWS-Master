import { consoleTargetForDecision, formatAnswer, maskAccount } from '../server/conversation.js';

const state = {
  url: 'https://eu-west-1.console.aws.amazon.com/ec2/home?region=eu-west-1#Home:',
  service: 'ec2',
  region: 'eu-west-1',
  account: '123456789012'
};

const disconnected = formatAnswer({ mode: 'answer', answer: 'anything' }, state, { connected: false });
if (!/see your AWS console/i.test(disconnected)) throw new Error('Disconnected answer is wrong');

const answered = formatAnswer({ mode: 'answer', answer: 'This is the model answer.' }, state, { connected: true });
if (answered !== 'This is the model answer.') throw new Error('LLM answer was not used verbatim');

const target = consoleTargetForDecision(
  { mode: 'navigate', consoleTarget: { service: 'ec2', view: 'instances' } },
  state
);
if (!target) throw new Error('Decision console target missing');
if (!target.url.includes('eu-west-1')) throw new Error('Console target did not use the browser region');
if (!target.url.includes('#Instances:')) throw new Error('Console target did not open the EC2 instances table');

const alreadyThere = consoleTargetForDecision(
  { mode: 'navigate', consoleTarget: { service: 'ec2', view: 'instances' } },
  { ...state, url: 'https://eu-west-1.console.aws.amazon.com/ec2/home?region=eu-west-1#Instances:' }
);
if (alreadyThere) throw new Error('Already-open table was navigated again');

const noRegion = consoleTargetForDecision(
  { mode: 'navigate', consoleTarget: { service: 'ec2', view: 'instances' } },
  { ...state, region: null }
);
if (noRegion) throw new Error('Missing region produced a guessed navigation target');

if (maskAccount('123456789012') !== '1234••••9012') throw new Error('Account masking failed');

console.log('[conversation] LLM answer rendering PASS');
console.log('[conversation] console target uses browser region only PASS');
console.log('[conversation] ALL PASS');
