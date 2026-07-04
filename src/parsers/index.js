const { whtouchParser } = require("./whtouch");
const { cool18Parser } = require("./cool18");
const { pixivParser } = require("./pixiv");
const { zww630Parser } = require("./zww630");
const { jjwxcParser } = require("./jjwxc");
const { genericParser } = require("./generic");

const parsers = [
  whtouchParser,
  cool18Parser,
  pixivParser,
  zww630Parser,
  jjwxcParser,
  genericParser
];

function getParser(url) {
  return parsers.find((parser) => parser.match(url)) || genericParser;
}

module.exports = {
  getParser,
  parsers
};
