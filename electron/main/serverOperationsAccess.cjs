function canUseServerOperations(alternateHandoff, state) {
  return !alternateHandoff && state?.initialized === true && state.locked === false;
}
module.exports = { canUseServerOperations };
