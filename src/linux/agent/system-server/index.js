let WantParseUri, startAbility;
let AMS;
let startAbilityArgCount = 0;
let AppScheduler;
let killApplication;
let killApplicationArgCount = 0;
let stringInit;
const pendingLaunches = new Map();

const AMS_MODULE_NAME = 'libabilityms.z.so';
const WANT_PARSE_URI_SYMBOL = '_ZN4OHOS5AAFwk4Want12WantParseUriEPKc';
const AMS_INSTANCE_SYMBOL = '_ZN4OHOS5AAFwk21AbilityManagerService9instance_E';
/* Newer releases add a trailing parameter to StartAbility; try both signatures. */
const START_ABILITY_SYMBOLS = [
  { name: '_ZN4OHOS5AAFwk21AbilityManagerService12StartAbilityERKNS0_4WantEii', argc: 3 },
  { name: '_ZN4OHOS5AAFwk21AbilityManagerService12StartAbilityERKNS0_4WantEiim', argc: 4 },
];

const APP_SCHEDULER_INSTANCE_SYMBOL = '_ZN4OHOS16DelayedSingletonINS_5AAFwk12AppSchedulerEE9instance_E';
const KILL_APPLICATION_SYMBOLS = [
  { name: '_ZN4OHOS5AAFwk12AppScheduler15KillApplicationERKNSt3__h12basic_stringIcNS2_11char_traitsIcEENS2_9allocatorIcEEEEbiSA_', argc: 4 },
  { name: '_ZN4OHOS5AAFwk12AppScheduler15KillApplicationERKNSt3__h12basic_stringIcNS2_11char_traitsIcEENS2_9allocatorIcEEEEbi', argc: 3 },
];

console.log('initting system server agent in PID', Process.id)

function tryGetExport(module, name) {
  try {
    return module.getExportByName(name);
  } catch (e) {
    return null;
  }
}

function resolveAms () {
  if (WantParseUri !== undefined)
    return;

  const module = Process.getModuleByName(AMS_MODULE_NAME);

  const wantParseUriPtr = Module.getGlobalExportByName(WANT_PARSE_URI_SYMBOL);
  if (wantParseUriPtr === null)
    throw new Error('WantParseUri is not available');
  WantParseUri = new NativeFunction(wantParseUriPtr, 'pointer', ['pointer']);

  for (const variant of START_ABILITY_SYMBOLS) {
    const address = tryGetExport(module, variant.name);
    if (address === null)
      continue;
    startAbility = (variant.argc === 3)
      ? new NativeFunction(address, 'int', ['pointer', 'pointer', 'int', 'int'])
      : new NativeFunction(address, 'int', ['pointer', 'pointer', 'int', 'int', 'uint64']);
    startAbilityArgCount = variant.argc;
    console.log('resolved StartAbility with ' + variant.argc + ' arguments');
    break;
  }
  if (startAbilityArgCount === 0)
    throw new Error('no supported StartAbility overload');

  const instanceAddress = tryGetExport(module, AMS_INSTANCE_SYMBOL);
  if (instanceAddress === null)
    throw new Error('AbilityManagerService::instance_ is not available');
  AMS = instanceAddress.readPointer();
}

function resolveScheduler () {
  if (AppScheduler !== undefined)
    return;

  const module = Process.getModuleByName(AMS_MODULE_NAME);
  const instanceAddress = tryGetExport(module, APP_SCHEDULER_INSTANCE_SYMBOL);
  if (instanceAddress === null)
    throw new Error('AppScheduler instance is not available');
  AppScheduler = instanceAddress.readPointer();

  for (const variant of KILL_APPLICATION_SYMBOLS) {
    const address = tryGetExport(module, variant.name);
    if (address === null)
      continue;
    killApplication = (variant.argc === 4)
      ? new NativeFunction(address, 'int', ['pointer', 'pointer', 'uchar', 'int', 'pointer'])
      : new NativeFunction(address, 'int', ['pointer', 'pointer', 'uchar', 'int']);
    killApplicationArgCount = variant.argc;
    console.log('resolved KillApplication with ' + variant.argc + ' arguments');
    break;
  }
  if (killApplicationArgCount === 0)
    throw new Error('no supported KillApplication overload');
}

function makeStdString (text) {
  if (stringInit === undefined) {
    const libcxx = Process.getModuleByName('libc++.so');
    stringInit = new NativeFunction(
      libcxx.getExportByName('_ZNSt3__h12basic_stringIcNS_11char_traitsIcEENS_9allocatorIcEEE6__initEPKcmm'),
      'void', ['pointer', 'pointer', 'ulong', 'ulong']);
  }

  const buffer = Memory.alloc(32);
  stringInit(buffer, Memory.allocUtf8String(text), text.length, text.length);
  return buffer;
}

rpc.exports = {
  getFrontmostApplication(scope) {
  },
  enumerateApplications(identifiers, scope) {
  },
  getProcessName(pkgName, uid) {
      //var f = new File('/proc/self/cmdline', 'r')
      //var name = f.readLine()
      //f.close()
      return 'foundation'
  },
  getProcessParameters(pids, scope) {
  },
  startActivity(pkgName, activity, uid) {
      try {
          performLaunchOperation(pkgName, uid, () => {
              resolveAms();
              var want = make_want(pkgName, activity)
              var ret = (startAbilityArgCount === 3)
                  ? startAbility(AMS, want, 0xffffffff, 0xffffffff)
                  : startAbility(AMS, want, 0xffffffff, 0xffffffff, 0)
              console.log('startAbility returns: ', ret)
          });
      } catch (e) {
          console.log('error starting ability:', e)
      }
  },
  sendBroadcast(pkgName, receiver, action, uid) {
  },
  stopPackage(pkgName, uid) {
      try {
          resolveScheduler();
          const ret = (killApplicationArgCount === 4)
              ? killApplication(AppScheduler, makeStdString(pkgName), 0, 0, makeStdString('frida-hmos'))
              : killApplication(AppScheduler, makeStdString(pkgName), 0, 0);
          console.log('KillApplication returns: ', ret);
          return ret === 0;
      } catch (e) {
          console.log('error stopping package:', e);
          return false;
      }
  },
  tryStopPackageByPid(pid) {
  },
};


function performLaunchOperation(pkgName, uid, operation) {
  const processName = pkgName

  tryFinishLaunch(processName);

  const timer = setTimeout(() => {
    if (pendingLaunches.get(processName) === timer)
      tryFinishLaunch(processName);
  }, 10000);
  pendingLaunches.set(processName, timer);

  try {
    return operation();
  } catch (e) {
    tryFinishLaunch(processName);
    throw e;
  }
}

function tryFinishLaunch(processName) {
  const timer = pendingLaunches.get(processName);
  if (timer === undefined)
    return false;

  pendingLaunches.delete(processName);
  clearTimeout(timer);
  return true;
}

function stripPrefix(str, prefix) {
    if (str.startsWith(prefix)) {
        return str.slice(prefix.length);
    }
    return str;
}

function make_want(bundlename, abilityname) {
    var want_header = '#Intent;'
    var want_end = ';end'
    var action_home = 'action.system.home'
    var entity_home = 'entity.system.home'
    var hasAbility = (abilityname !== null) && (abilityname !== undefined) && (abilityname.length > 0)
    var target = ''
    if (hasAbility)
        target = ';ability=' + stripPrefix(abilityname, bundlename + '.')
    var uri = Memory.allocUtf8String(`${want_header}action=${action_home};entity=${entity_home};bundle=${bundlename}${target}${want_end}`)
    console.log('making Want for bundle name', bundlename, ', ability', hasAbility ? target.substring(9) : '(implicit)')
    var want = WantParseUri(uri)
    if (want == null) {
        console.log('error making want')
    }
    return want
}
