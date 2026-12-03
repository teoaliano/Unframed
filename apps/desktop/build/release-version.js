const SEMVER = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function parse(tag) {
  const match = SEMVER.exec(tag ?? '');
  return match ? match.slice(1).map(Number) : null;
}

function releaseVersion(tag, latestTag) {
  const next = parse(tag);
  if (!next) throw new Error(`${tag} is not a vX.Y.Z tag.`);
  if (latestTag) {
    const latest = parse(latestTag);
    if (!latest) throw new Error(`The latest Release ${latestTag} is not a vX.Y.Z tag.`);
    const order = next.map((part, i) => part - latest[i]).find((diff) => diff !== 0) ?? 0;
    if (order <= 0) throw new Error(`${tag} is not higher than the latest Release ${latestTag}.`);
  }
  return next.join('.');
}

module.exports = { releaseVersion };

if (require.main === module) {
  try {
    process.stdout.write(`${releaseVersion(process.argv[2], process.argv[3])}\n`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  }
}
