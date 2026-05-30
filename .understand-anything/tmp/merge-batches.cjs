const fs = require('fs');
const path = require('path');
const dir = '/Users/caodanyang/ai-code/.understand-anything/intermediate';

const files = fs.readdirSync(dir).filter(f => /^batch-\d+.*\.json$/.test(f));
console.log('Found batch files:', files.join(', '));

let allNodes = [];
let allEdges = [];
const nodeIds = new Set();

for (const file of files) {
  const data = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
  if (data.nodes) {
    for (const node of data.nodes) {
      if (!nodeIds.has(node.id)) {
        nodeIds.add(node.id);
        allNodes.push(node);
      }
    }
  }
  if (data.edges) {
    allEdges.push(...data.edges);
  }
}

const edgeSet = new Set();
const uniqueEdges = [];
for (const edge of allEdges) {
  const key = edge.source + '|' + edge.target + '|' + edge.type;
  if (!edgeSet.has(key) && edge.source !== edge.target) {
    edgeSet.add(key);
    uniqueEdges.push(edge);
  }
}

const validEdges = uniqueEdges.filter(e => nodeIds.has(e.source) && nodeIds.has(e.target));

const graph = { nodes: allNodes, edges: validEdges };
fs.writeFileSync(path.join(dir, 'assembled-graph.json'), JSON.stringify(graph, null, 2));
console.log('Assembled: ' + allNodes.length + ' nodes, ' + validEdges.length + ' edges');
console.log('Dropped ' + (uniqueEdges.length - validEdges.length) + ' dangling edges');
