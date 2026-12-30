// macOS display modes, run by /usr/bin/osascript (JavaScript for Automation), started by display-rate.cjs.
//   list <displayId>          prints { current, modes }
//   hold <displayId> <index>  switches, then waits for its input to close. macOS undoes the change when this
//                             process ends, so the screen comes back even if Relay is killed.
/* global ObjC, $ */
ObjC.import('CoreGraphics'); ObjC.import('Foundation');
ObjC.bindFunction('CGDisplayCopyAllDisplayModes', ['id', ['unsigned int', 'id']]);
ObjC.bindFunction('CGDisplayCopyDisplayMode', ['id', ['unsigned int']]);
ObjC.bindFunction('CGDisplayModeGetRefreshRate', ['double', ['id']]);
['CGDisplayModeGetWidth', 'CGDisplayModeGetHeight', 'CGDisplayModeGetPixelWidth', 'CGDisplayModeGetPixelHeight'].forEach(function (name) { ObjC.bindFunction(name, ['unsigned long', ['id']]); });
ObjC.bindFunction('CGDisplayModeIsUsableForDesktopGUI', ['bool', ['id']]);
ObjC.bindFunction('CGDisplaySetDisplayMode', ['int', ['unsigned int', 'id', 'id']]);
function describe(mode, id) {
  // The size covers points and pixels: a sharp (HiDPI) mode is never swapped for a blurred one.
  return { id: id, width: Number($.CGDisplayModeGetWidth(mode)) * 100000 + Number($.CGDisplayModeGetPixelWidth(mode)), height: Number($.CGDisplayModeGetHeight(mode)) * 100000 + Number($.CGDisplayModeGetPixelHeight(mode)), rate: Number($.CGDisplayModeGetRefreshRate(mode)) };
}
function run(argv) { // eslint-disable-line no-unused-vars
  var display = Number(argv[1]), all = $.CGDisplayCopyAllDisplayModes(display, $({ kCGDisplayResolution: true }));
  if (argv[0] === 'hold') {
    var code = $.CGDisplaySetDisplayMode(display, all.objectAtIndex(Number(argv[2])), $());
    $.NSFileHandle.fileHandleWithStandardOutput.writeData($(JSON.stringify({ code: code }) + '\n').dataUsingEncoding($.NSUTF8StringEncoding));
    if (!code) $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
    return '';
  }
  var modes = [];
  for (var i = 0; i < Number(all.count); i++) if ($.CGDisplayModeIsUsableForDesktopGUI(all.objectAtIndex(i))) modes.push(describe(all.objectAtIndex(i), i));
  return JSON.stringify({ current: describe($.CGDisplayCopyDisplayMode(display), -1), modes: modes });
}
