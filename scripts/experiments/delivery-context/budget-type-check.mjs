import {execFileSync} from 'node:child_process';
import {lstatSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {tasks} from './tasks.mjs';

// Supplement the frozen runtime Trials with a compile-only test of the specified public type.
// The consumer exercises both assignability directions including the exported function result.
export function checkBudgetType(root, parent, workspace) {
  const tmp = mkdtempSync(path.join(parent,'types-'));
  try {
    const ts = path.join(root,'interfaces/control-center/node_modules/typescript');
    const source = path.join(workspace,tasks.budget.files[0]);
    const stat = lstatSync(source);
    if (!stat.isFile() || stat.size > 2_000_000 || realpathSync(source) !== path.join(realpathSync(workspace),tasks.budget.files[0])) return false;
    writeFileSync(path.join(tmp,'product.mts'),readFileSync(source));
    writeFileSync(path.join(tmp,'consumer.mts'),[
      'import {parseBudgetIntent, type BudgetIntent} from "./product.mts";',
      'type Expected = {kind:"none"} | {kind:"clarification",message:string} | {kind:"goal_budget",mode:"add"|"set",tokens:number,resume:boolean};',
      'type Check<T extends true> = T;',
      'type ExactA = Check<[BudgetIntent] extends [Expected] ? true : false>;',
      'type ExactB = Check<[Expected] extends [BudgetIntent] ? true : false>;',
      'type Result = Check<[ReturnType<typeof parseBudgetIntent>] extends [BudgetIntent] ? true : false>;',
      'const run: (text: string) => Expected = parseBudgetIntent;',
    ].join('\n'));
    execFileSync('/usr/bin/sandbox-exec',['-p','(version 1) (allow default) (deny network*) (deny file-write*)',
      process.execPath,'--permission','--allow-fs-read='+tmp,'--allow-fs-read='+ts,path.join(ts,'bin/tsc'),
      '--ignoreConfig','--noEmit','--strict','--typeRoots',path.join(tmp,'types'),
      '--skipLibCheck','--target','ES2022','--module','NodeNext','--allowImportingTsExtensions','consumer.mts'],
    {cwd:tmp,env:{PATH:'/usr/bin:/bin'},stdio:'pipe',timeout:15_000});
    return true;
  } catch { return false; }
  finally { rmSync(tmp,{recursive:true,force:true}); }
}
