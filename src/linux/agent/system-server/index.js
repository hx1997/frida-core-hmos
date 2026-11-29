let WantParseUri, startAbility;
let AMS;
const pendingLaunches = new Map();

console.log('initting system server agent in PID', Process.id)
var WantParseUriPtr = Module.getGlobalExportByName('_ZN4OHOS5AAFwk4Want12WantParseUriEPKc')
WantParseUri = new NativeFunction(WantParseUriPtr, 'pointer', ['pointer'])
var startAbilityPtr = Process.getModuleByName('libabilityms.z.so').getSymbolByName('_ZN4OHOS5AAFwk21AbilityManagerService12StartAbilityERKNS0_4WantEii')
startAbility = new NativeFunction(startAbilityPtr, 'int', ['pointer', 'pointer', 'int', 'int'])

AMS = Process.getModuleByName('libabilityms.z.so').getExportByName('_ZN4OHOS5AAFwk21AbilityManagerService9instance_E').readPointer()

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
              var want = make_want(pkgName, activity)
              var ret = startAbility(AMS, want, 0xffffffff, 0xffffffff)
              console.log('startAbility returns: ', ret)
          });
      } catch (e) {
          console.log('error starting ability:', e)
      }
  },
  sendBroadcast(pkgName, receiver, action, uid) {
  },
  stopPackage(pkgName, uid) {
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

function make_std_string(str) {
    var stdstr = Memory.alloc(0x20)
    var size = (str.length << 1) & 1  // isTiny bit
    var capacity = str.length
    var ptr = Memory.allocUtf8String(str)
    stdstr.writeUInt(size)
    stdstr.add(0x8).writeUInt(capacity)
    stdstr.add(0x10).writePointer(ptr)
    return stdstr
}

function stripPrefix(str, prefix) {
    if (str.startsWith(prefix)) {
        return str.slice(prefix.length);
    }
    return str;
}

function make_want(bundlename, abilityname) {
    var strippedAbilityName = stripPrefix(abilityname, bundlename + '.')
    var want_header = '#Intent;'
    var want_end = ';end'
    var action_home = 'action.system.home'
    var entity_home = 'entity.system.home'
    var uri = Memory.allocUtf8String(`${want_header}action=${action_home};entity=${entity_home};bundle=${bundlename};ability=${strippedAbilityName}${want_end}`)
    console.log('making Want for bundle name', bundlename, ', ability', strippedAbilityName)
    var want = WantParseUri(uri)
    if (want == null) {
        console.log('error making want')
    }
    return want
}
