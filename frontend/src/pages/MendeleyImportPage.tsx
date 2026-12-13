import { useState } from 'react';
import { FolderInput } from 'lucide-react';
import { citationApi } from '@/services/api';

interface Entry {
  index: number;
  authors: string[];
  title: string;
  journal: string;
  year: string;
  doi: string;
  orcids: string[];
  publisher: string;
  issn: string;
  lookup: string;
  warning: string;
}

interface RisResult {
  folder_name: string;
  filename: string;
  count: number;
  enriched: number;
  ris: string;
  entries: Entry[];
  steps: string[];
}

function downloadRis(filename: string, ris: string) {
  const blob = new Blob([ris], { type: 'application/x-research-info-systems;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export default function MendeleyImportPage() {
  const [references, setReferences] = useState('');
  const [folderName, setFolderName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<RisResult | null>(null);

  const convert = async () => {
    setError('');
    setResult(null);
    if (!references.trim()) {
      setError('Paste the references first.');
      return;
    }
    if (!folderName.trim()) {
      setError('Type the folder name you will use in Mendeley.');
      return;
    }
    setBusy(true);
    try {
      const { data } = await citationApi.mendeleyRis(references, folderName.trim());
      const payload = data as RisResult;
      setResult(payload);
      downloadRis(payload.filename, payload.ris);
    } catch (err: unknown) {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      setError(typeof detail === 'string' ? detail : 'The reference list could not be converted.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="max-w-5xl">
      <div className="flex items-start gap-3 mb-6">
        <FolderInput className="w-8 h-8 text-earth-400 mt-1" />
        <div>
          <h2 className="text-2xl font-semibold">Mendeley folder file</h2>
          <p className="text-gray-400 mt-1 max-w-3xl">
            Paste a whole reference list and name the folder. Each reference is looked up on
            Crossref and OpenAlex so the file uses the published title, author names, DOI, and
            ORCID when a confident match exists. In Mendeley Desktop, create that folder,
            highlight it, and use File → Add Files.
          </p>
          <a
            className="btn-secondary inline-block mt-4"
            href="/Mendeley-Folder-Import.zip"
            download="Mendeley-Folder-Import.zip"
          >
            Download plugin zip
          </a>
          <p className="text-xs text-gray-500 mt-2 max-w-3xl">
            On citation.xdgen.com open Admin, then Plugins, and choose this zip. It contains
            manifest.json and index.html. The plugin also places those references into a Word file.
          </p>
        </div>
      </div>

      <div className="panel p-5 space-y-4">
        <label className="block" htmlFor="mendeley-folder">
          <span className="block text-sm text-gray-200 mb-1">Mendeley folder name</span>
          <input
            id="mendeley-folder"
            className="input-field"
            value={folderName}
            maxLength={80}
            placeholder="Chapter 3"
            onChange={(event) => setFolderName(event.target.value)}
          />
        </label>
        <label className="block" htmlFor="mendeley-paste">
          <span className="block text-sm text-gray-200 mb-1">References</span>
          <span className="block text-xs text-gray-500 mb-2">
            Paste up to 300 references. Numbered lists, blank lines between entries, DOI lines,
            IEEE, APA, Vancouver, or an existing RIS file all work. Names, DOI, ORCID, journal,
            volume, and pages are corrected from the web when the match is confident.
          </span>
          <textarea
            id="mendeley-paste"
            className="input-field min-h-[18rem] font-mono text-sm leading-relaxed"
            value={references}
            placeholder={'[1] J. R. Landis and G. G. Koch, "The measurement of observer agreement for categorical data," Biometrics, vol. 33, no. 1, pp. 159-174, 1977.'}
            onChange={(event) => setReferences(event.target.value)}
          />
        </label>
        {error && <p className="text-sm text-red-300">{error}</p>}
        <button className="btn-primary" type="button" disabled={busy} onClick={() => void convert()}>
          {busy ? 'Looking up references…' : 'Look up and download'}
        </button>
      </div>

      {result && (
        <div className="mt-6 space-y-4">
          <section className="panel p-5">
            <h3 className="font-medium mb-2">
              {result.count} {result.count === 1 ? 'reference' : 'references'} for folder “{result.folder_name}”
            </h3>
            <p className="text-sm text-gray-300 mb-3">
              {result.enriched} matched on Crossref or OpenAlex. ORCID numbers are stored in the
              Mendeley notes field, next to the corrected author names.
            </p>
            <p className="text-sm text-gray-400 mb-4">
              The file <span className="text-gray-200">{result.filename}</span> has started downloading.
              If the browser blocked it, download it again.
            </p>
            <button
              className="btn-secondary"
              type="button"
              onClick={() => downloadRis(result.filename, result.ris)}
            >
              Download {result.filename} again
            </button>
            <ol className="mt-5 space-y-2 text-sm text-gray-300 list-decimal pl-5">
              {result.steps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
            <p className="text-xs text-gray-500 mt-4">
              If the folder count is short, search Mendeley for the keyword “{result.folder_name}” and
              drag the missing rows onto the folder. A reference already in your library is left as
              the existing copy.
            </p>
          </section>

          <section className="panel p-5 overflow-x-auto">
            <h3 className="font-medium mb-3">What will be imported</h3>
            <table className="w-full text-sm text-left">
              <thead className="text-gray-500">
                <tr>
                  <th className="py-2 pr-3 font-medium">#</th>
                  <th className="py-2 pr-3 font-medium">Year</th>
                  <th className="py-2 pr-3 font-medium">Authors</th>
                  <th className="py-2 pr-3 font-medium">Title</th>
                  <th className="py-2 pr-3 font-medium">DOI</th>
                  <th className="py-2 font-medium">Web</th>
                </tr>
              </thead>
              <tbody>
                {result.entries.map((entry) => (
                  <tr key={entry.index} className="border-t border-gray-800 align-top">
                    <td className="py-2 pr-3 text-gray-500">{entry.index}</td>
                    <td className="py-2 pr-3">{entry.year || '—'}</td>
                    <td className="py-2 pr-3">
                      {entry.authors.length === 0 && '—'}
                      {entry.authors.map((name, index) => (
                        <p key={`${entry.index}-${name}`}>
                          {name}
                          {entry.orcids[index] && (
                            <span className="block text-xs text-gray-500">{entry.orcids[index]}</span>
                          )}
                        </p>
                      ))}
                    </td>
                    <td className="py-2 pr-3">
                      <p>{entry.title}</p>
                      {entry.journal && <p className="text-xs text-gray-500 mt-1">{entry.journal}</p>}
                      {entry.warning && <p className="text-xs text-amber-300 mt-1">{entry.warning}</p>}
                    </td>
                    <td className="py-2 pr-3 text-gray-400 break-all">{entry.doi || '—'}</td>
                    <td className="py-2 text-gray-400">{entry.lookup || 'Pasted only'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </div>
      )}
    </div>
  );
}
