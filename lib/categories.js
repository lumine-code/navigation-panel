const categories = ["info", "success", "warning", "error"];

function categoryIsVisible(item, states) {
  const classes = item.classList;
  if (classes?.length) {
    for (const name of categories) {
      if (classes.includes(name)) return Boolean(states[name]);
    }
  }
  return Boolean(states.standard);
}

module.exports = { categoryIsVisible };
