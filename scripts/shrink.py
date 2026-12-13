# Verkleinert die Vorschaubilder der Beispiel-Beiträge (schnelleres Laden)
import glob
from PIL import Image, ImageOps
for f in glob.glob('img/content/*.jpg'):
    im = Image.open(f)
    if max(im.size) <= 900: continue
    im = ImageOps.exif_transpose(im).convert('RGB'); im.thumbnail((900, 900))
    im.save(f, quality=82, optimize=True)
