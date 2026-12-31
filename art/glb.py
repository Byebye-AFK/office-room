"""Writes binary glTF files."""
import io, json, struct
from pathlib import Path
import numpy as np
from PIL import Image


class Glb:
    def __init__(self):
        self.doc = dict(asset=dict(version='2.0', generator='Agent Office art'), extensionsUsed=['KHR_mesh_quantization'], extensionsRequired=['KHR_mesh_quantization'],
                        scene=0, scenes=[dict(nodes=[0])], nodes=[], meshes=[], skins=[], materials=[], textures=[], images=[],
                        samplers=[dict(magFilter=9729, minFilter=9987)], accessors=[], bufferViews=[], buffers=[])
        self.blob = bytearray()

    def view(self, data, target=None, stride=None):
        self.blob += b'\0' * (-len(self.blob) % 4)
        v = dict(buffer=0, byteOffset=len(self.blob), byteLength=len(data))
        if target: v['target'] = target
        if stride: v['byteStride'] = stride
        self.blob += data; self.doc['bufferViews'].append(v)
        return len(self.doc['bufferViews']) - 1

    def accessor(self, array, kind, target=34962, normalized=False, bounds=False):
        array = np.ascontiguousarray(array); array = array.reshape(len(array), -1)
        code = {'float32': 5126, 'uint8': 5121, 'int8': 5120, 'uint16': 5123, 'int16': 5122, 'uint32': 5125}[array.dtype.name]
        width = array.shape[1] * array.itemsize; stride = None
        if width % 4 and target == 34962:
            array8 = np.zeros((len(array), width + (-width % 4)), np.uint8); array8[:, :width] = array.view(np.uint8).reshape(len(array), width)
            data, stride = array8.tobytes(), array8.shape[1]
        else: data = array.tobytes()
        a = dict(bufferView=self.view(data, target, stride), componentType=code, count=len(array), type=kind)
        if normalized: a['normalized'] = True
        if bounds: a['min'], a['max'] = array.min(0).tolist(), array.max(0).tolist()
        self.doc['accessors'].append(a)
        return len(self.doc['accessors']) - 1

    def texture(self, path, size, quality=84):
        for key in ('extensionsUsed', 'extensionsRequired'):
            if 'EXT_texture_webp' not in self.doc[key]: self.doc[key].append('EXT_texture_webp')
        image = path if isinstance(path, Image.Image) else Image.open(path); image = image.convert('RGBA' if 'A' in image.getbands() else 'RGB')
        if image.width > size: image = image.resize((size, size * image.height // image.width), Image.LANCZOS)
        out = io.BytesIO(); image.save(out, 'WEBP', quality=quality, method=4)
        self.doc['images'].append(dict(bufferView=self.view(out.getvalue()), mimeType='image/webp'))
        self.doc['textures'].append(dict(sampler=0, extensions=dict(EXT_texture_webp=dict(source=len(self.doc['images']) - 1))))
        return dict(index=len(self.doc['textures']) - 1)

    def save(self, path):
        self.doc = {k: v for k, v in self.doc.items() if v != []}
        self.doc['buffers'] = [dict(byteLength=len(self.blob))]
        text = json.dumps(self.doc, separators=(',', ':')).encode(); text += b' ' * (-len(text) % 4); self.blob += b'\0' * (-len(self.blob) % 4)
        Path(path).write_bytes(struct.pack('<III', 0x46546C67, 2, 28 + len(text) + len(self.blob)) + struct.pack('<II', len(text), 0x4E4F534A) + text + struct.pack('<II', len(self.blob), 0x004E4942) + bytes(self.blob))


def linear(color):
    c = np.array([int(color[i:i + 2], 16) / 255 for i in (1, 3, 5)])
    return np.where(c <= .04045, c / 12.92, ((c + .055) / 1.055) ** 2.4).round(4).tolist() + [1]
