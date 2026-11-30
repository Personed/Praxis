// happy-dom rejects `animation.finished` on cancel() without marking it
// handled (browsers mark it handled per the Web Animations spec), so BoopFace
// interrupting its own animations would surface as unhandled rejections.
const AnimationClass = (globalThis as { Animation?: typeof Animation }).Animation;
if (AnimationClass) {
  const cancel = AnimationClass.prototype.cancel;
  AnimationClass.prototype.cancel = function (this: Animation) {
    this.finished?.catch(() => undefined);
    cancel.call(this);
  };
}
